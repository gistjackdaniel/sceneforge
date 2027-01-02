import { spawn } from "node:child_process";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/**
 * How the crew reaches Claude. `api` uses the Anthropic SDK with the server's credentials. `code` asks the Claude Code
 * installed and signed in on this machine (`claude -p`, no tools unless it searches), for a person trying the editor on
 * their own computer. A service for other people uses `api`.
 */
export type Block = { type: "text"; text: string } | { type: "image"; mediaType: "image/jpeg" | "image/png"; data: string };
export type Effort = "low" | "medium" | "high";
export type Ask = { label: string; system: string; content: Block[]; effort: Effort };
export type Source = { url: string; title: string };
export type Usage = { calls: number; inputTokens: number; outputTokens: number; costUsd?: number };

export interface Mind {
  readonly via: "api" | "code";
  readonly model: string;
  /** One answer that fits a JSON schema. */
  answer(ask: Ask, schema: object, signal?: AbortSignal): Promise<{ value: unknown; usage: Usage }>;
  /** Searches the web and writes what it found. `sources` are the pages the searches returned, for checking a citation. */
  search(ask: Ask, signal?: AbortSignal): Promise<{ text: string; sources: Source[]; usage: Usage }>;
}

/** No usable answer: the call failed, the model declined, or the answer breaks its rules. The message is for the director. */
export class CrewError extends Error {
  /** `detail` is for the server's log: what the director cannot act on. */
  constructor(message: string, readonly detail?: string) { super(message); }
}

export const CREW_MODEL = "claude-opus-5-6";
const MAX_TOKENS = 16_000;

const LIMITS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format", "multipleOf", "$schema", "default"];

/** A zod schema as structured outputs take it: limits the API does not know become words, and every object is closed. */
export const wireSchema = (schema: z.ZodType): object => {
  const plain = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(plain);
    if (!node || typeof node !== "object") return node;
    const entries = Object.entries(node);
    const limits = entries.filter(([key, value]) => LIMITS.includes(key) && !["$schema", "default"].includes(key) && typeof value !== "object" && Math.abs(Number(value)) !== Number.MAX_SAFE_INTEGER);
    const kept: Record<string, unknown> = Object.fromEntries(entries.filter(([key]) => !LIMITS.includes(key)).map(([key, value]) => [
      key, key === "properties" ? Object.fromEntries(Object.entries(value as object).map(([name, child]) => [name, plain(child)])) : plain(value),
    ]));
    if (kept.type === "object") kept.additionalProperties = false;
    if (limits.length) kept.description = [kept.description, limits.map(([key, value]) => `${key} ${String(value)}`).join(", ")].filter(Boolean).join(". ");
    return kept;
  };
  return plain(z.toJSONSchema(schema, { io: "input" })) as object;
};

const usageOf = (usage: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }, costUsd?: number): Usage => ({
  calls: 1, inputTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
  outputTokens: usage.output_tokens ?? 0, ...(costUsd === undefined ? {} : { costUsd }),
});

export class ApiMind implements Mind {
  readonly via = "api";
  constructor(readonly model: string, private readonly client = new Anthropic()) {}

  private async send(ask: Ask, extra: Partial<Anthropic.Beta.Messages.MessageCreateParamsNonStreaming>, messages: Anthropic.Beta.Messages.BetaMessageParam[], signal?: AbortSignal) {
    let response: Anthropic.Beta.Messages.BetaMessage;
    try {
      response = await this.client.beta.messages.stream({
        model: this.model, max_tokens: MAX_TOKENS, system: ask.system, messages, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        ...extra, output_config: { effort: ask.effort, ...extra.output_config },
      }, { signal }).finalMessage();
    } catch (error) {
      if (error instanceof Anthropic.APIUserAbortError) throw error;
      if (error instanceof Anthropic.APIConnectionError) throw new CrewError("Claude에 연결하지 못했습니다.");
      if (error instanceof Anthropic.APIError) throw new CrewError(`Claude가 ${error.status ?? "오류"}로 답했습니다: ${error.message}`);
      throw error;
    }
    if (response.stop_reason === "refusal") throw new CrewError("Claude가 이 요청을 거절했습니다.");
    if (response.stop_reason === "max_tokens") throw new CrewError("Claude의 답이 길이 제한에서 잘렸습니다.");
    return response;
  }

  private content(ask: Ask): Anthropic.Beta.Messages.BetaContentBlockParam[] {
    return ask.content.map((block) => (block.type === "text" ? block : { type: "image", source: { type: "base64", media_type: block.mediaType, data: block.data } }));
  }

  async answer(ask: Ask, schema: object, signal?: AbortSignal) {
    const response = await this.send(ask, { output_config: { format: { type: "json_schema", schema: schema as Record<string, unknown> } } }, [{ role: "user", content: this.content(ask) }], signal);
    if ((response.stop_reason as string) === "schema_enforcement_failed") throw new CrewError("Claude의 답이 형식에 맞지 않았습니다.");
    const text = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    try {
      return { value: JSON.parse(text) as unknown, usage: usageOf(response.usage) };
    } catch {
      throw new CrewError("Claude의 답이 JSON이 아닙니다.");
    }
  }

  async search(ask: Ask, signal?: AbortSignal) {
    const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: "user", content: this.content(ask) }];
    const sources: Source[] = [];
    let usage: Usage = { calls: 0, inputTokens: 0, outputTokens: 0 };
    // A long search turn can pause; sending it back lets the server go on.
    for (let turn = 0; turn < 4; turn += 1) {
      const response = await this.send(ask, { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 6 }] }, messages, signal);
      usage = addUsage(usage, usageOf(response.usage));
      for (const block of response.content) {
        if (block.type === "web_search_tool_result" && Array.isArray(block.content)) sources.push(...block.content.map(({ url, title }) => ({ url, title })));
      }
      if (response.stop_reason !== "pause_turn") {
        return { text: response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""), sources, usage };
      }
      messages.push({ role: "assistant", content: response.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
    }
    throw new CrewError("웹 조사가 끝나지 않았습니다.");
  }
}

type CodeEvent = { type: string; is_error?: boolean; result?: string; structured_output?: unknown; total_cost_usd?: number; usage?: Record<string, number>; message?: { content?: unknown }; tool_use_result?: unknown };

const URL_IN_TEXT = /https?:\/\/[^\s"'<>\\)\]]+/g;

export class CodeMind implements Mind {
  readonly via = "code";
  constructor(readonly model: string, private readonly command = "claude") {}

  private run(ask: Ask, args: string[], signal?: AbortSignal): Promise<{ events: CodeEvent[]; result: CodeEvent; usage: Usage }> {
    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const content = ask.content.map((block) => (block.type === "text" ? block : { type: "image", source: { type: "base64", media_type: block.mediaType, data: block.data } }));
    return new Promise((settle, fail) => {
      const child = spawn(this.command, [
        "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", this.model, "--effort", ask.effort,
        "--system-prompt", ask.system, "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", ...args,
      ], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, signal });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      child.once("error", (error) => fail(error.name === "AbortError" ? error : new CrewError(`Claude Code를 실행하지 못했습니다: ${error.message}`)));
      child.once("close", (code) => {
        const events = Buffer.concat(out).toString("utf8").split("\n").flatMap((line): CodeEvent[] => {
          try { return line.startsWith("{") ? [JSON.parse(line) as CodeEvent] : []; } catch { return []; }
        });
        const result = events.filter((event) => event.type === "result").pop();
        if (!result || result.is_error) {
          fail(new CrewError(`Claude Code가 답하지 않았습니다: ${result?.result ?? (Buffer.concat(err).toString("utf8").trim().slice(-300) || `종료 코드 ${code}`)}`));
        } else settle({ events, result, usage: usageOf(result.usage ?? {}, result.total_cost_usd) });
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
    });
  }

  async answer(ask: Ask, schema: object, signal?: AbortSignal) {
    const { result, usage } = await this.run(ask, ["--tools", "", "--json-schema", JSON.stringify(schema)], signal);
    if (result.structured_output === undefined) throw new CrewError("Claude의 답이 형식에 맞지 않았습니다.");
    return { value: result.structured_output, usage };
  }

  async search(ask: Ask, signal?: AbortSignal) {
    const { events, result, usage } = await this.run(ask, ["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch", "WebFetch"], signal);
    const sources = events.filter((event) => event.type === "user").flatMap((event) =>
      [...JSON.stringify([event.message, event.tool_use_result]).matchAll(URL_IN_TEXT)].map(([url]) => ({ url, title: "" })));
    return { text: result.result ?? "", sources, usage };
  }
}

export const addUsage = (a: Usage, b: Usage): Usage => ({
  calls: a.calls + b.calls, inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
  ...(a.costUsd === undefined && b.costUsd === undefined ? {} : { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) }),
});

/**
 * Asks and checks. `check` returns what is wrong, in words the model can act on; one wrong answer is sent back with them,
 * a second fails the call.
 */
export const askFor = async <T>(
  mind: Mind, ask: Ask, schema: z.ZodType<T>, options: { signal?: AbortSignal; spent?: (usage: Usage) => void; check?: (value: T) => string | undefined } = {},
): Promise<T> => {
  const wire = wireSchema(schema);
  let content = ask.content;
  for (let attempt = 0; ; attempt += 1) {
    const { value, usage } = await mind.answer({ ...ask, content }, wire, options.signal);
    options.spent?.(usage);
    const parsed = schema.safeParse(value);
    const wrong = parsed.success ? options.check?.(parsed.data) : z.prettifyError(parsed.error);
    if (parsed.success && !wrong) return parsed.data;
    if (attempt === 1) throw new CrewError(`${ask.label}의 답이 두 번 어긋나 멈췄습니다. 다시 불러 주세요.`, wrong);
    content = [...ask.content, { type: "text", text: `Your last answer broke a rule. Fix only that and answer again.\nWrong: ${wrong}\nYour last answer: ${JSON.stringify(value)}` }];
  }
};

export const dataUrlBlock = (url: string): Block => {
  const [, mediaType, data] = /^data:(image\/(?:jpeg|png));base64,(.*)$/s.exec(url)!;
  return { type: "image", mediaType: mediaType as "image/jpeg" | "image/png", data };
};

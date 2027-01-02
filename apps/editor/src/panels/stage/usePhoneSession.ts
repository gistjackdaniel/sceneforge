import { useEffect, useEffectEvent, useReducer, useRef } from "react";
import {
  MOBILE_CAMERA_API,
  editorSessionViewSchema,
  heldTakeSchema,
  mobilePairProgressSchema,
  type EditorSessionView,
  type HeldTake,
  type MobileLinkStage,
  type MobilePair,
  type MobilePairSettings,
  type MobilePairTransport,
  type SessionPlan,
} from "../../domain/shot/mobileCaptureProtocol";
import type { TakeAudio } from "../../domain/shot/types";
import type { SessionMark } from "../../application/services/mobileCameraTake";
import { takeAudioSha256, writeTakeAudio } from "../../infrastructure/persistence/takeAudioStore";

const route = `${MOBILE_CAMERA_API}/pair`;
const POLL_MS = 100;
/** A phone that has not reported for this long is out of reach. */
export const PHONE_SILENT_MS = 2_500;

export type TakeResult = { ok: true; takeId: string; name: string; shotName: string } | { ok: false; takeId: string; message: string };

/** The editor's view of the phone session. One owner: this hook, mounted with the stage, not the drawer. */
export type PhoneSession =
  | { kind: "idle" }
  | { kind: "linking"; transport: MobilePairTransport; stage: "request" | MobileLinkStage }
  | { kind: "live"; pair: MobilePair; view?: EditorSessionView; failedPolls: number; lastTake?: TakeResult; mark?: SessionMark }
  | { kind: "ended"; reason: string };

type Event =
  | { type: "connect"; transport: MobilePairTransport }
  | { type: "stage"; stage: MobileLinkStage }
  | { type: "linked"; pair: MobilePair }
  | { type: "end"; reason: string }
  | { type: "polled"; view: EditorSessionView; anchor: SessionMark["scene"] | undefined }
  | { type: "set-mark"; anchor: SessionMark["scene"] | undefined }
  | { type: "poll-failed" }
  | { type: "took"; result: TakeResult };

/** The phone's current tracked pose, standing for the shot camera at frame 0. */
const markFrom = (view: EditorSessionView, anchor: SessionMark["scene"] | undefined): SessionMark | undefined => {
  const phone = view.phone;
  if (!anchor || !phone?.pose || phone.tracking !== "normal" || phone.ageMs > PHONE_SILENT_MS) return undefined;
  return { device: { position: phone.pose.position, rotation: phone.pose.quaternion }, scene: anchor };
};

const step = (state: PhoneSession, event: Event): PhoneSession => {
  switch (event.type) {
    case "connect": return state.kind === "linking" || state.kind === "live" ? state : { kind: "linking", transport: event.transport, stage: "request" };
    case "stage": return state.kind === "linking" ? { ...state, stage: event.stage } : state;
    case "linked": return state.kind === "linking" ? { kind: "live", pair: event.pair, failedPolls: 0 } : state;
    case "end": return state.kind === "idle" ? state : { kind: "ended", reason: event.reason };
    case "polled": {
      if (state.kind !== "live") return state;
      // A phone back in standby has restarted its camera, so its tracking world, and the old mark, are gone.
      const mark = event.view.phone?.state === "standby" ? undefined : state.mark ?? markFrom(event.view, event.anchor);
      return { ...state, view: event.view, failedPolls: 0, mark };
    }
    case "set-mark": return state.kind === "live" ? { ...state, mark: (state.view && markFrom(state.view, event.anchor)) ?? state.mark } : state;
    case "poll-failed": return state.kind === "live" ? { ...state, failedPolls: state.failedPolls + 1 } : state;
    case "took": return state.kind === "live" ? { ...state, lastTake: event.result } : state;
  }
};

export type PhoneTone = "off" | "ready" | "rolling" | "busy" | "warn";

/** One line for the header chip and the panel: where the phone is in its take, in the operator's words. */
export const phoneSummary = (state: PhoneSession, takeNumber: number | undefined): { label: string; tone: PhoneTone } => {
  if (state.kind === "idle") return { label: "Phone · Off", tone: "off" };
  if (state.kind === "ended") return { label: "Phone · Session ended", tone: "off" };
  if (state.kind === "linking") return { label: "Phone · Linking…", tone: "busy" };
  const phone = state.view?.phone;
  const take = takeNumber ? ` · Take ${takeNumber}` : "";
  if (state.failedPolls >= 3) return { label: "Phone · Reconnecting to the editor server…", tone: "warn" };
  if (state.view?.relay === "lost") return { label: "Phone · Link lost", tone: "warn" };
  if (!phone) return { label: "Phone · Waiting for the phone", tone: "busy" };
  if (phone.ageMs > PHONE_SILENT_MS) return { label: "Phone · Lost", tone: "warn" };
  switch (phone.state) {
    case "standby": return { label: "Phone · Connected", tone: "busy" };
    case "ready": return { label: `Phone · Ready${take}`, tone: "ready" };
    case "countdown": return { label: `Phone · Rolling in…${take}`, tone: "rolling" };
    case "rolling": return { label: `Phone · Rolling${take}`, tone: "rolling" };
    // The slate may already name the next take while the phone still reports the one it sent.
    case "sending": return { label: "Phone · Receiving take", tone: "busy" };
    case "received": return { label: state.lastTake?.ok ? `Phone · ${state.lastTake.name} received` : "Phone · Take received", tone: "ready" };
    case "unconfirmed": return { label: "Phone · Take not confirmed", tone: "warn" };
  }
};

const editorHeaders = ({ code, editorKey }: MobilePair) => ({ Authorization: `Bearer ${code}.${editorKey}` });
const release = (pair: MobilePair) => void fetch(route, { method: "DELETE", headers: editorHeaders(pair), keepalive: true }).catch(() => undefined);

const messageOf = async (response: Response) => {
  const problem: unknown = await response.json().catch(() => undefined);
  return problem && typeof problem === "object" && "message" in problem && typeof problem.message === "string"
    ? problem.message : "Couldn't create a phone link. Use the SceneForge editor server.";
};

/**
 * Pair a phone once and receive take after take.
 * A take is acknowledged only after `commit` put it in a shot, so the phone shows "received" only then.
 * A failed poll is retried; only the user or the server ends the session.
 */
export function usePhoneSession({ plan, anchor, commit }: {
  plan: SessionPlan | undefined;
  /** Where a new mark lands: the shot camera at frame 0. */
  anchor: SessionMark["scene"] | undefined;
  commit: (take: HeldTake, audio: TakeAudio | undefined) => TakeResult;
}) {
  const [state, dispatch] = useReducer(step, { kind: "idle" });
  const linking = useRef<AbortController | undefined>(undefined);
  const livePair = useRef<MobilePair | undefined>(undefined);
  const pair = state.kind === "live" ? state.pair : undefined;
  livePair.current = pair;
  const commitTake = useEffectEvent(commit);
  const anchorNow = useRef(anchor);
  anchorNow.current = anchor;

  const connect = async (transport: MobilePairTransport, settings: MobilePairSettings) => {
    linking.current?.abort();
    const abort = new AbortController();
    linking.current = abort;
    dispatch({ type: "connect", transport });
    try {
      const response = await fetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...settings, transport }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) throw new Error(await messageOf(response));
      const lines = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await lines.read();
        buffered += value ?? "";
        const complete = buffered.split("\n");
        buffered = complete.pop() ?? "";
        for (const line of complete.filter(Boolean)) {
          const progress = mobilePairProgressSchema.parse(JSON.parse(line));
          if ("stage" in progress) dispatch({ type: "stage", stage: progress.stage });
          else if ("error" in progress) throw new Error(progress.error);
          else if (abort.signal.aborted) release(progress.pair);
          else return dispatch({ type: "linked", pair: progress.pair });
        }
        if (done) throw new Error("The editor server closed the phone link.");
      }
    } catch (error) {
      if (!abort.signal.aborted) dispatch({ type: "end", reason: error instanceof Error ? error.message : "Couldn't create a phone link." });
    }
  };

  const cancel = () => {
    linking.current?.abort();
    dispatch({ type: "end", reason: "Pairing cancelled." });
  };

  const end = () => {
    if (pair) release(pair);
    dispatch({ type: "end", reason: "Session ended. Connect again to keep shooting." });
  };

  const cue = (kind: "roll" | "cut") => {
    if (!pair) return;
    void fetch(`${route}/cue`, { method: "POST", headers: { ...editorHeaders(pair), "Content-Type": "application/json" }, body: JSON.stringify({ kind }) })
      .catch(() => undefined);
  };

  // Tell the phone what it shoots next whenever the slate or the shot clock changes.
  const planKey = plan && JSON.stringify(plan);
  useEffect(() => {
    if (!pair || !planKey) return;
    void fetch(route, { method: "PUT", headers: { ...editorHeaders(pair), "Content-Type": "application/json" }, body: planKey }).catch(() => undefined);
  }, [pair, planKey]);

  useEffect(() => {
    if (!pair) return;
    const abort = new AbortController();
    const headers = editorHeaders(pair);
    const refused = new Set<string>();
    let timer: number | undefined;
    const deliver = async (takeId: string) => {
      const response = await fetch(`${route}/takes/${takeId}`, { headers, signal: abort.signal });
      if (response.status === 404) return;
      if (!response.ok) throw new Error("Couldn't read the phone take.");
      const take = heldTakeSchema.parse(await response.json());
      // The audio bytes are saved in this browser before the take is committed, so "received" covers them too.
      let audio: TakeAudio | undefined;
      if (take.audio) {
        const bytes = await fetch(`${route}/takes/${takeId}/audio`, { headers, signal: abort.signal });
        if (!bytes.ok) throw new Error("Couldn't read the take audio.");
        const buffer = await bytes.arrayBuffer();
        const hash = await takeAudioSha256(buffer);
        await writeTakeAudio(hash, buffer);
        audio = { hash, ...take.audio };
      }
      if (abort.signal.aborted) return;
      const result = commitTake(take, audio);
      dispatch({ type: "took", result });
      // A take that can't go in a shot stays held, so the phone never reads "received" for it.
      if (!result.ok) return void refused.add(takeId);
      const ack = await fetch(`${route}/takes/${takeId}`, { method: "DELETE", headers, signal: abort.signal });
      if (!ack.ok && ack.status !== 404) throw new Error("Couldn't confirm the phone take.");
    };
    const poll = async () => {
      try {
        const response = await fetch(route, { headers, signal: abort.signal });
        if (response.status === 404) return dispatch({ type: "end", reason: "The phone session ended on the server. Connect again." });
        if (!response.ok) throw new Error("Couldn't reach the phone session.");
        const view = editorSessionViewSchema.parse(await response.json());
        if (abort.signal.aborted) return;
        dispatch({ type: "polled", view, anchor: anchorNow.current });
        for (const takeId of view.pending) {
          if (!refused.has(takeId) && !abort.signal.aborted) await deliver(takeId);
        }
      } catch {
        if (abort.signal.aborted) return;
        dispatch({ type: "poll-failed" });
      }
      if (!abort.signal.aborted) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [pair]);

  // The session outlives the drawer. It ends with the page or the stage.
  useEffect(() => {
    const leave = () => { if (livePair.current) release(livePair.current); };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      linking.current?.abort();
      leave();
    };
  }, []);

  const setMark = () => dispatch({ type: "set-mark", anchor: anchorNow.current });

  return { state, connect, cancel, end, cue, setMark };
}

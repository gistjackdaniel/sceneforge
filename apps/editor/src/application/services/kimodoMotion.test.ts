import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AMBIENT_IDLE_SOURCES, sliceSomaMotion } from "../../domain/performance/ambient";
import { somaMotionSchema } from "../../domain/sceneAuthoring/somaMotion";
import { loadIdleLibrary } from "./kimodoMotion";

const bytes = (uri: string) => readFileSync(new URL(`../../../public${uri}`, import.meta.url));
afterEach(() => vi.unstubAllGlobals());

describe("the idle library", () => {
  it("fetches the idle clips once a page, cut to their windows, and fetches again after a failure", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    await expect(loadIdleLibrary()).rejects.toThrow();
    const fetched = vi.fn(async (uri: string) => new Response(bytes(uri)));
    vi.stubGlobal("fetch", fetched);
    const library = await loadIdleLibrary();
    expect(library).toEqual(AMBIENT_IDLE_SOURCES.map(({ uri, fromSeconds, toSeconds }) =>
      sliceSomaMotion(somaMotionSchema.parse(JSON.parse(bytes(uri).toString("utf8"))), fromSeconds, toSeconds)));
    expect(await loadIdleLibrary()).toBe(library);
    expect(fetched.mock.calls.map(([uri]) => uri)).toEqual(AMBIENT_IDLE_SOURCES.map(({ uri }) => uri));
  });
});

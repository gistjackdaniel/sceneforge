import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askedCuts, masters, openSessions, rememberAsked } from "./crewMemory";

describe("what this browser waits for", () => {
  const kept = new Map<string, string>();
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) }));
  afterEach(() => { kept.clear(); vi.unstubAllGlobals(); });

  it("gives an ended session to one taker, with the clip it was about", () => {
    openSessions.put("crew-grade-1", { jobId: "h3-1" });
    openSessions.put("crew-writing-1", {});
    expect(openSessions.take("crew-grade-1")).toEqual({ jobId: "h3-1" });
    expect(openSessions.take("crew-grade-1")).toBeUndefined();
    expect(openSessions.take("crew-writing-1")).toEqual({});
  });
  it("remembers a cut's state once and forgets the oldest", () => {
    for (let index = 0; index < 41; index += 1) rememberAsked(`hash-${index}`);
    rememberAsked("hash-1");
    expect(askedCuts()).toHaveLength(40);
    expect(askedCuts()[0]).toBe("hash-2");
    expect(askedCuts()[39]).toBe("hash-1");
  });
  it("reads nothing from what another version wrote", () => {
    kept.set("sceneforge.masters", JSON.stringify([["h3-1", { recipe: 1 }]]));
    expect(masters.all()).toEqual([]);
  });
});

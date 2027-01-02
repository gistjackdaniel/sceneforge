import { useState } from "react";
import { tr } from "../../domain/language";
import type { Room } from "./crewContext";

/** Hands the director's text to the storyboard and the voice, with the proxy as it is now and what the last cut missed. */
export const useHandOver = (room: Room) => {
  const { crew, ready, production } = room;
  const [asking, setAsking] = useState(false);
  const hand = async (text = production.writing ?? "") => {
    setAsking(true);
    try {
      await crew.start({ kind: "writing", shot: { ...await room.brief(), writing: text } });
    } catch (error) {
      room.say(error instanceof Error ? error.message : tr("글을 넘기지 못했습니다.", "The writing was not handed over."));
    } finally {
      setAsking(false);
    }
  };
  return { hand, asking, free: Boolean(crew.availability?.available) && !crew.running && !asking && ready };
};

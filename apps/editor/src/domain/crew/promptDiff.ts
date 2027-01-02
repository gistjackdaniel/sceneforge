import type { PromptSheet } from "./session";

export type SheetLine = { owner: string; text: string; state: "same" | "new" };
export type SheetSection = { name: string; lines: SheetLine[]; gone: string[] };

/** A sentence ends at a full stop before a space or a line break. A decimal point has no space after it. */
export const sentences = (text: string): string[] =>
  text.split(/\n+/).flatMap((line) => line.split(/(?<=[.!?”"])\s+(?=[A-Z<“"(\[-])/)).map((line) => line.trim()).filter(Boolean);

/**
 * The sheet against the prompt the last clip was made with: which sentences are new, and which of the old ones are gone.
 * `before` is that clip's whole prompt. Without one nothing is new.
 */
export const sheetDiff = (sheet: PromptSheet, before: string | undefined): { sections: SheetSection[]; changed: number } => {
  const old = before === undefined ? undefined : before.replace(/\s+/g, " ");
  const now = sheet.prompt.replace(/\s+/g, " ");
  let changed = 0;
  const sections = sheet.sections.map((section): SheetSection => ({
    name: section.name, gone: [],
    lines: section.said.map(({ owner, text }) => {
      const fresh = old !== undefined && !old.includes(text.replace(/\s+/g, " ").trim());
      if (fresh) changed += 1;
      return { owner, text, state: fresh ? "new" : "same" };
    }),
  }));
  if (before !== undefined) {
    const gone = sentences(before).filter((sentence) => !now.includes(sentence.replace(/\s+/g, " ")) && !/^\w[\w ]*:$/.test(sentence));
    changed += gone.length;
    if (gone.length) sections.push({ name: "", lines: [], gone });
  }
  return { sections, changed };
};

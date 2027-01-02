/**
 * The language the director reads. Korean is the source and the default; English is for the crew room's English demo
 * (`demo/crewDemo.ts`). Both sentences stand where the text is written, so one cannot be changed without seeing the other.
 * What a video model reads is English in either language and never comes through here.
 */
export type Language = "ko" | "en";

let read: Language = "ko";

/** Set once, before anything is drawn. */
export const readIn = (language: Language): void => { read = language; };
export const tr = (ko: string, en: string): string => (read === "en" ? en : ko);
/** "1 beat", "6 beats". */
export const many = (count: number, one: string, more = `${one}s`): string => `${count} ${count === 1 ? one : more}`;
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

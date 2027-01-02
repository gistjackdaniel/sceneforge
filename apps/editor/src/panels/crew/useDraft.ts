import { useEffect, useRef, useState } from "react";

/** Text that is typed here and saved to the shot when the director leaves the field, so an undo takes back a whole edit. */
export function useDraft(saved: string, save: (text: string) => void) {
  const [text, setText] = useState(saved);
  const typed = useRef(false);
  useEffect(() => { if (!typed.current) setText(saved); }, [saved]);
  const commit = () => {
    typed.current = false;
    if (text !== saved) save(text);
  };
  return { text, commit, change: (next: string) => { typed.current = true; setText(next); } };
}

import { useState } from "react";

/** Text as most forms' actions store it. */
const trimmed = (text: string) => text.trim();

/**
 * The text of a form's field, starting from the saved value. The same value can be saved somewhere else in the app while
 * this page is left, and Next keeps a page it navigates away from with its state (React Activity): coming back, a field
 * nobody edited takes the new saved value, or it would show the old one and Save would put it back. What the coach typed
 * stays. `pending` says a save is under way, and `stored` gives text as the server stores it, so that what it leaves out
 * (spaces around it, say) is no edit.
 */
export function useSavedValue(saved: string, pending: boolean, stored: (text: string) => string = trimmed) {
  const [value, setValue] = useState(saved);
  const [from, setFrom] = useState(saved);
  // Whether the field changed while a save was under way: one typed back meanwhile looks unedited, and would be lost.
  const [late, setLate] = useState(false);
  if (saved !== from) {
    setFrom(saved);
    setLate(false);
    if (!late && stored(value) === stored(from)) setValue(saved);
  }
  const change = (next: string) => {
    if (pending) setLate(true);
    setValue(next);
  };
  return [value, change] as const;
}

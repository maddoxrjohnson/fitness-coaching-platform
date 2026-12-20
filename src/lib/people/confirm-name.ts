/** A typed name as the delete confirm compares it: Unicode NFC, trimmed, any run of white space as one space, any case. */
export const normalName = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/** Typed instead of the name to delete a question or a waitlist entry. */
export const DELETE_WORD = "delete";

/** Whether `typed` is the word "delete", which alone confirms deleting several questions at once. */
export const isDeleteWord = (typed: string) => normalName(typed) === DELETE_WORD;

/**
 * Whether `typed` confirms deleting a question or waitlist entry sent in under `name`: the name, or the word "delete",
 * as a stranger picks that name and it may be one nobody can type (invisible characters, say).
 */
export const confirmsDelete = (typed: string, name: string) => {
  const t = normalName(typed);
  return t !== "" && (t === normalName(name) || t === DELETE_WORD);
};

/** A typed name as the delete confirm compares it: Unicode NFC, trimmed, any run of white space as one space, any case. */
export const normalName = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

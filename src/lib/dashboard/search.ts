import type { ClientListItem } from "./queries";

const STATUS_WORDS: Record<ClientListItem["status"]["display"], string> = {
  missed: "missed",
  overdue: "overdue",
  incomplete: "incomplete",
  to_review: "to review",
  waiting: "waiting",
  off_schedule: "off schedule",
  no_schedule: "no schedule",
  due: "due",
  done: "done",
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Keeps clients whose name or status label contains the query; every word must match. Empty query keeps all. */
export function filterClients<T extends Pick<ClientListItem, "name" | "status">>(clients: readonly T[], query: string): T[] {
  const words = norm(query).split(" ").filter(Boolean);
  if (words.length === 0) return [...clients];
  return clients.filter((c) => {
    const hay = `${norm(c.name)} ${STATUS_WORDS[c.status.display]}`;
    return words.every((w) => hay.includes(w));
  });
}

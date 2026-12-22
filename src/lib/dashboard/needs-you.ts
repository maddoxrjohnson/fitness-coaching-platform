import type { ClientListItem } from "./queries";

/** Whether a client is in the dashboard's "Needs you" group, and in the count above it: a check-in to act on, or an item to review. */
export const needsYou = (c: Pick<ClientListItem, "status" | "reviewCount">): boolean => c.status.needsAttention || c.reviewCount > 0;

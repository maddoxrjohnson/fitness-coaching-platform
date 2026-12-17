import type { Db } from "../../db/types";
import { getClientStage } from "../clients/stage";
import { type ClientDetail, type ClientListItem, getClientDetail } from "./queries";

export type Selection = {
  detail: ClientDetail | null;
  /** The list row to highlight; null when the shown client is not on the list. */
  selectedId: string | null;
  /** The shown client's stage when it is not on the check-in list (onboarding or archived); null otherwise. */
  offListStage: string | null;
};

/**
 * Which client the dashboard shows. `?client=` picks a listed client; a real client that is not on the list (an
 * onboarding stage, or archived) is still shown, so its plan, draft sheet and settings stay reachable from the Pipeline.
 * Anything else falls back to the first listed client.
 */
export async function selectClient(db: Db, listed: ClientListItem[], wanted: string | null, now: Date): Promise<Selection> {
  const onList = listed.find((c) => c.id === wanted);
  if (!onList && wanted) {
    const stage = await getClientStage(db, wanted);
    // An active or lapsed client missing from `listed` was filtered out by the search, so it keeps the old fallback.
    if (stage && stage !== "active" && stage !== "lapsed") {
      const detail = await getClientDetail(db, wanted, now);
      if (detail) return { detail, selectedId: null, offListStage: stage };
    }
  }
  const selectedId = onList?.id ?? listed[0]?.id ?? null;
  return { detail: selectedId ? await getClientDetail(db, selectedId, now) : null, selectedId, offListStage: null };
}

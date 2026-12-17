/**
 * Pose numbers in a check-in. Week-to-week comparison matches pose 1 with pose 1. A photo keeps the number the coach
 * gave it; the rest, in send order, take the lowest free number. So an untouched check-in is 1, 2, 3 by send order,
 * and a photo added by a later import cannot collide with a relabelled one. Pure.
 */

/** `photos` in send order; the result keeps that order. If two photos claim one number, the first sent keeps it. */
export function poseSlots<T extends { pose: number | null }>(photos: readonly T[]): (Omit<T, "pose"> & { pose: number })[] {
  const taken = new Set<number>();
  const kept = photos.map((p) => {
    if (p.pose === null || taken.has(p.pose)) return null;
    taken.add(p.pose);
    return p.pose;
  });
  let free = 1;
  return photos.map((p, i) => {
    let pose = kept[i];
    if (pose === null) {
      while (taken.has(free)) free++;
      pose = free;
      taken.add(pose);
    }
    return { ...p, pose };
  });
}

/** The numbers a photo can take: every number in use or below it, plus one spare for a pose the client left out. */
export function poseChoices(slots: readonly { pose: number }[]): number[] {
  const top = Math.max(slots.length, ...slots.map((s) => s.pose)) + 1;
  return Array.from({ length: top }, (_, i) => i + 1);
}

/** Moves one photo to `pose`. A photo already there takes the moved photo's old number, so the two swap. */
export function movePose<T extends { id: string; pose: number }>(slots: readonly T[], id: string, pose: number): T[] {
  const from = slots.find((s) => s.id === id)?.pose;
  return slots.map((s) => {
    if (s.id === id) return { ...s, pose };
    return s.pose === pose && from !== undefined ? { ...s, pose: from } : s;
  });
}

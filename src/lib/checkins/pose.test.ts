import { describe, expect, it } from "vitest";
import { movePose, poseChoices, poseSlots } from "./pose";

const photos = (...poses: (number | null)[]) => poses.map((pose, i) => ({ id: `p${i}`, pose }));
const slots = (...poses: (number | null)[]) => poseSlots(photos(...poses)).map((p) => p.pose);

describe("poseSlots", () => {
  it("numbers an untouched check-in by send order", () => {
    expect(slots(null, null, null)).toEqual([1, 2, 3]);
  });

  it("keeps a coach-set number and gives the rest the lowest free ones, in send order", () => {
    expect(slots(null, 2, null)).toEqual([1, 2, 3]);
    expect(slots(null, 1, null)).toEqual([2, 1, 3]);
    expect(slots(3, null, null)).toEqual([3, 1, 2]);
    expect(slots(5, null)).toEqual([5, 1]);
  });

  it("gives a photo added by a later import a number nobody holds", () => {
    expect(slots(2, 1, 3, null)).toEqual([2, 1, 3, 4]);
    expect(slots(1, 3, null)).toEqual([1, 3, 2]);
  });

  it("never returns a number twice, even if two rows claim one", () => {
    expect(slots(2, 2, null)).toEqual([2, 1, 3]);
  });

  it("handles an empty check-in", () => {
    expect(slots()).toEqual([]);
  });
});

describe("poseChoices", () => {
  it("offers every number in use plus one spare", () => {
    expect(poseChoices(poseSlots(photos(null, null)))).toEqual([1, 2, 3]);
    expect(poseChoices(poseSlots(photos(5, null)))).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("movePose", () => {
  const start = poseSlots(photos(null, null, null));
  const poses = (s: { pose: number }[]) => s.map((p) => p.pose);

  it("swaps with the photo holding the number", () => {
    expect(poses(movePose(start, "p0", 3))).toEqual([3, 2, 1]);
  });

  it("just moves to a free number", () => {
    expect(poses(movePose(start, "p1", 4))).toEqual([1, 4, 3]);
  });
});

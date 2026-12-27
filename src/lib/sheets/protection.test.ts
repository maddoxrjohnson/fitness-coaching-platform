import { describe, expect, it } from "vitest";
import { gridRange } from "./a1";
import { CLIENT_TABS } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import { CLIENT_PROTECTION, CLIENT_PROTECTION_DESCRIPTION, type ClientTab, FileInTrash, NotFileOwner, type ProtectedRange, type TabProtection, fileOwnerEmail, gridRangeA1, protectionProblems, protectionRequests, withoutOwner } from "./protection";
import { appProtectionRule, asReadBack } from "./test-grid";

const OWNER = "coach@example.com";
const CLIENT = "client@example.com";

/** The nine client tabs with sheet ids 0 to 8, each with `rules(tab)`. */
const file = (rules: (tab: { sheetId: number; title: ClientTab }) => ProtectedRange[]): TabProtection[] =>
  CLIENT_TABS.map((title, sheetId) => ({ sheetId, title, rules: rules({ sheetId, title }) }));
/** Every client tab with the app's rule, as Google returns it (a 0 left out). */
const matching = () => file((tab) => [asReadBack(appProtectionRule(tab, OWNER))]);
/** A matching file with one tab's rules changed. */
function withTab(title: ClientTab, change: (rules: ProtectedRange[], sheetId: number) => ProtectedRange[] | void): TabProtection[] {
  return matching().map((t) => (t.title === title ? { ...t, rules: change(t.rules, t.sheetId) ?? t.rules } : t));
}

/**
 * Rules shaped like a hand-built client file: three overlapping Daily Tracker rules and a whole-tab Logbook
 * rule with the client as an editor, and template-made coach-only rules that leave cells open the app writes.
 */
const handBuiltShape = () =>
  file(({ sheetId, title }) => {
    const id = 100 + sheetId * 10;
    const whole = { sheetId };
    const coach = (...open: string[]): ProtectedRange[] => [{ protectedRangeId: id, range: whole, editors: { users: [OWNER] }, unprotectedRanges: open.map((r) => gridRange(sheetId, r)) }];
    if (title === "Daily Tracker") {
      return [
        { protectedRangeId: id, range: whole, editors: { users: [OWNER, CLIENT] }, unprotectedRanges: [gridRange(sheetId, "C6:D420")] },
        { protectedRangeId: id + 1, range: gridRange(sheetId, "C6:D420"), editors: { users: [OWNER, CLIENT] } },
        { protectedRangeId: id + 2, range: gridRange(sheetId, "C6:D420"), editors: { users: [OWNER, CLIENT] } },
      ];
    }
    if (title === "Logbook") return [{ protectedRangeId: id, range: whole, editors: { users: [OWNER, CLIENT] }, unprotectedRanges: [gridRange(sheetId, "G5:NG93")] }];
    if (title === "Dashboard") return coach("C9:C12", "A29:H31");
    if (title === "Supplements") return coach("A4:F18");
    if (title === "Refeed Day") return coach(...Array.from({ length: 48 }, (_, i) => `C${21 + i}:D${21 + i}`));
    if (title === "Food Swaps") return coach("B2:I6");
    return coach();
  });

describe("CLIENT_PROTECTION", () => {
  it("covers exactly the nine client tabs, leaving open only the Daily Tracker inputs and the Logbook entry blocks", () => {
    expect(Object.keys(CLIENT_PROTECTION).sort()).toEqual([...CLIENT_TABS].sort());
    expect(Object.entries(CLIENT_PROTECTION).filter(([, open]) => open.length > 0).map(([tab]) => tab)).toEqual(["Daily Tracker", "Logbook"]);
    expect(CLIENT_PROTECTION["Daily Tracker"]).toEqual(["C6:D420", "H6:H420"]);
    expect(CLIENT_PROTECTION.Logbook).toEqual(["G7:NG15", "G20:NG28", "G33:NG41", "G46:NG54", "G59:NG67", "G72:NG80", "G85:NG93"]);
  });
});

describe("protectionRequests", () => {
  it("sends nothing for a file that already matches, whatever the order of its open ranges and the case of the owner", () => {
    expect(protectionRequests(matching(), OWNER)).toEqual([]);
    const shuffled = withTab("Logbook", (rules) => [{ ...rules[0], unprotectedRanges: [...rules[0].unprotectedRanges!].reverse(), editors: { users: ["Coach@Example.com"] } }]);
    expect(protectionRequests(shuffled, OWNER)).toEqual([]);
    expect(protectionProblems(shuffled, OWNER)).toEqual([]);
  });

  it("replaces every old rule of a hand-built client file with one rule per differing tab, with the spec's open ranges", () => {
    const tabs = handBuiltShape();
    const requests = protectionRequests(tabs, OWNER);
    const deletes = requests.filter((r) => "deleteProtectedRange" in r).map((r) => (r.deleteProtectedRange as { protectedRangeId: number }).protectedRangeId);
    const changed = ["Dashboard", "Daily Tracker", "Logbook", "Supplements", "Refeed Day", "Food Swaps"];
    expect(deletes).toEqual(tabs.filter((t) => changed.includes(t.title)).flatMap((t) => t.rules.map((r) => r.protectedRangeId)));
    const adds = requests.filter((r) => "addProtectedRange" in r).map((r) => (r.addProtectedRange as { protectedRange: ProtectedRange }).protectedRange);
    expect(adds).toEqual(
      tabs.filter((t) => changed.includes(t.title)).map((t) => ({
        range: { sheetId: t.sheetId },
        description: CLIENT_PROTECTION_DESCRIPTION,
        warningOnly: false,
        editors: { users: [OWNER], domainUsersCanEdit: false },
        unprotectedRanges: CLIENT_PROTECTION[t.title as ClientTab].map((r) => gridRange(t.sheetId, r)),
      })),
    );
    // Each tab's deletes come before its add, tab by tab.
    expect(requests.map((r) => Object.keys(r)[0])).toEqual(["deleteProtectedRange", "addProtectedRange", "deleteProtectedRange", "deleteProtectedRange", "deleteProtectedRange", ...Array(4).fill(["addProtectedRange", "deleteProtectedRange"]).flat(), "addProtectedRange"]);
    expect(adds.find((p) => p.range!.sheetId === 5)!.unprotectedRanges).toHaveLength(7);
  });

  it("adds a rule to a tab with none, and leaves alone tabs that are not client tabs", () => {
    const tabs = [...withTab("Supplements", () => []), { sheetId: 20, title: "Plan", rules: [] }];
    expect(protectionRequests(tabs, OWNER).map((r) => Object.keys(r)[0])).toEqual(["addProtectedRange"]);
  });

  it("refuses a rule it cannot delete, one with no id", () => {
    expect(() => protectionRequests(withTab("Dashboard", () => [{ range: { sheetId: 0 }, warningOnly: true }]), OWNER)).toThrow('tab "Dashboard" has a protection rule with no id, so it cannot be replaced');
  });
});

describe("protectionProblems", () => {
  it("passes a file with the app's rule on every client tab, sheet id 0 left out as Google does", () => {
    expect(matching()[0].rules[0].range).toEqual({});
    expect(protectionProblems(matching(), OWNER)).toEqual([]);
  });

  it("takes a rule with no range at all for the whole tab, as Google may send one for sheet id 0, but never a rule on a named range", () => {
    const noRange = withTab("Dashboard", (rules) => {
      const rule = { ...rules[0] };
      delete rule.range;
      return [rule];
    });
    expect(noRange[0].rules[0].range).toBeUndefined();
    expect(protectionProblems(noRange, OWNER)).toEqual([]);
    expect(protectionRequests(noRange, OWNER)).toEqual([]);
    const named = withTab("Low Day", (rules) => [{ ...rules[0], namedRangeId: "abc" }]);
    expect(protectionProblems(named, OWNER)).toEqual(['tab "Low Day" is protected on part of the tab, not the whole tab']);
  });

  it.each<[string, TabProtection[], string[]]>([
    ["an extra rule", withTab("High Day", (rules, sheetId) => [...rules, { protectedRangeId: 7, range: gridRange(sheetId, "C21:C30") }]), ['tab "High Day" has 2 protection rules, not one']],
    ["no rule", withTab("Low Day", () => []), ['tab "Low Day" is not protected']],
    ["a warning-only rule", withTab("Dashboard", (rules) => [{ ...rules[0], warningOnly: true }]), ['tab "Dashboard" is only warning-protected']],
    ["an extra editor", withTab("Daily Tracker", (rules) => [{ ...rules[0], editors: { users: [OWNER, CLIENT] } }]), ['tab "Daily Tracker" lets someone other than the coaching account edit it']],
    ["no editor listed", withTab("Daily Tracker", (rules) => [{ ...rules[0], editors: {} }]), ['tab "Daily Tracker" does not list the coaching account as its editor']],
    ["a group", withTab("Logbook", (rules) => [{ ...rules[0], editors: { users: [OWNER], groups: ["team@example.com"] } }]), ['tab "Logbook" lets a group edit it']],
    ["domain edit", withTab("Logbook", (rules) => [{ ...rules[0], editors: { users: [OWNER], domainUsersCanEdit: true } }]), ['tab "Logbook" lets everyone in the domain edit it']],
    ["a missing open range", withTab("Daily Tracker", (rules) => [{ ...rules[0], unprotectedRanges: rules[0].unprotectedRanges!.slice(0, 1) }]), ['tab "Daily Tracker" does not leave H6:H420 open for the client']],
    ["an extra open range", withTab("Supplements", (rules, sheetId) => [{ ...rules[0], unprotectedRanges: [gridRange(sheetId, "A4:F18")] }]), ['tab "Supplements" leaves A4:F18 open, which the app does not']],
    ["a duplicated open range", withTab("Daily Tracker", (rules) => [{ ...rules[0], unprotectedRanges: [...rules[0].unprotectedRanges!, rules[0].unprotectedRanges![1]] }]), ['tab "Daily Tracker" leaves H6:H420 open, which the app does not']],
    ["a wider open range", withTab("Logbook", (rules, sheetId) => [{ ...rules[0], unprotectedRanges: [gridRange(sheetId, "G5:NG93")] }]), ['tab "Logbook" leaves G5:NG93 open, which the app does not', ...CLIENT_PROTECTION.Logbook.map((r) => `tab "Logbook" does not leave ${r} open for the client`)]],
    ["a rule on part of the tab", withTab("Food Swaps", (rules, sheetId) => [{ ...rules[0], range: gridRange(sheetId, "A1:I20") }]), ['tab "Food Swaps" is protected on part of the tab, not the whole tab']],
    ["a rule on another tab's id", withTab("Refeed Day", (rules) => [{ ...rules[0], range: { sheetId: 3 } }]), ['tab "Refeed Day" is protected on part of the tab, not the whole tab']],
  ])("catches %s, naming the tab and never an email", (_, tabs, problems) => {
    expect(protectionProblems(tabs, OWNER)).toEqual(problems);
    expect(problems.join(" ")).not.toContain("@");
    // And the requests would repair just that tab.
    expect(protectionRequests(tabs, OWNER).filter((r) => "addProtectedRange" in r)).toHaveLength(1);
  });

  it("flags every tab of a hand-built client file the app's rule would change, and none it would not", () => {
    const problems = protectionProblems(handBuiltShape(), OWNER);
    expect([...new Set(problems.map((p) => /^tab "([^"]+)"/.exec(p)![1]))]).toEqual(["Dashboard", "Daily Tracker", "Logbook", "Supplements", "Refeed Day", "Food Swaps"]);
    expect(problems).toContain('tab "Daily Tracker" has 3 protection rules, not one');
    expect(problems).toContain('tab "Logbook" lets someone other than the coaching account edit it');
  });
});

describe("gridRangeA1", () => {
  it("names a bounded range, and an open-ended one, without the tab", () => {
    expect(gridRangeA1(gridRange(4, "G7:NG15"))).toBe("G7:NG15");
    expect(gridRangeA1({})).toBe("whole tab");
    expect(gridRangeA1({ startRowIndex: 5, endRowIndex: 420 })).toBe("rows 6:420");
    expect(gridRangeA1({ startColumnIndex: 2, endColumnIndex: 4 })).toBe("C:D");
  });

  it("names a range that starts on row 1 or in column A as Google returns it, with the 0s left out", () => {
    expect(gridRangeA1(asReadBack({ range: gridRange(0, "A1:J4") }).range!)).toBe("A1:J4");
    expect(gridRangeA1(asReadBack({ range: gridRange(3, "B1:I6") }).range!)).toBe("B1:I6");
    expect(gridRangeA1({ startColumnIndex: 2, endColumnIndex: 4, startRowIndex: 5 })).toBe("C6:D");
  });
});

describe("fileOwnerEmail", () => {
  const answering = (body: unknown) => {
    const calls: { method: string; url: string }[] = [];
    const api: GoogleApi = async (method, url) => (calls.push({ method, url }), body);
    return { api, calls };
  };

  it("reads the file's owners with one Drive GET and gives the coaching account's address", async () => {
    const { api, calls } = answering({ owners: [{ emailAddress: OWNER, me: true }] });
    expect(await fileOwnerEmail(api, "file1")).toBe(OWNER);
    expect(calls).toEqual([{ method: "GET", url: "https://www.googleapis.com/drive/v3/files/file1?supportsAllDrives=true&fields=owners(emailAddress%2Cme)%2Ctrashed" }]);
  });

  it("refuses a file the coaching account does not own, naming no account", async () => {
    for (const body of [{ owners: [{ emailAddress: CLIENT, me: false }] }, { owners: [] }, {}, { owners: [{ me: true }] }]) {
      await expect(fileOwnerEmail(answering(body).api, "file1")).rejects.toThrow(NotFileOwner);
      await expect(fileOwnerEmail(answering(body).api, "file1")).rejects.toThrow(/^the coaching account does not own the file, so the app cannot set its protection$/);
    }
  });

  it("refuses a file in the Drive trash, naming no account", async () => {
    const owners = [{ emailAddress: OWNER, me: true }];
    await expect(fileOwnerEmail(answering({ owners, trashed: true }).api, "file1")).rejects.toThrow(FileInTrash);
    await expect(fileOwnerEmail(answering({ owners, trashed: true }).api, "file1")).rejects.toThrow(/^the file is in the coaching Drive's trash$/);
    expect(await fileOwnerEmail(answering({ owners, trashed: false }).api, "file1")).toBe(OWNER);
  });
});

describe("withoutOwner", () => {
  it("replaces the owner's address in any case, and leaves text alone without one", () => {
    expect(withoutOwner("Invalid editor COACH@example.com; coach@example.com again", OWNER)).toBe("Invalid editor the coaching account; the coaching account again");
    // "." is matched literally, so only the local part goes from a near miss; a cut-off address loses its start too.
    expect(withoutOwner("coach@exampleXcom", OWNER)).toBe("the coaching account@exampleXcom");
    expect(withoutOwner("Invalid editor coach@exam", OWNER)).toBe("Invalid editor the coaching account@exam");
    expect(withoutOwner("coach@example.com", "")).toBe("coach@example.com");
  });
});

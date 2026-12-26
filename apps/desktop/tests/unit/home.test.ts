import { describe, expect, it } from "vitest";
import { appCards, clearables } from "../../src/core/apps";
import { buildTree } from "../../src/core/build";
import { canDelete } from "../../src/core/explain";
import { checkView } from "../../src/core/format";
import { makeDemo } from "../../src/core/demo";
import { driveOf, driveParts, homeFacts, shortPlace, UNUSED_SECS, wholeDrive } from "../../src/panels/home";

describe("Home and Free up space (D140)", () => {
  const now = 1_762_000_000;
  const tree = buildTree(checkView(makeDemo(20_000, 42, now)));
  const f = homeFacts(tree, now, {});

  it("counts what can be freed exactly as the checks offer it", () => {
    const roots: number[] = [];
    for (let c = tree.firstChild[0]; c >= 0; c = tree.nextSibling[c]) roots.push(c);
    const list = clearables(tree, roots);
    expect(f.freeableCount + f.lookFirstCount).toBe(list.length);
    expect(f.freeable + f.lookFirst).toBe(list.reduce((a, c) => a + c.bytes, 0));
    expect(f.freeable + f.lookFirst).toBeLessThanOrEqual(f.total);
  });

  it("\"Can be freed safely\" counts only what can go; Look first has its own number (D159)", () => {
    const roots: number[] = [];
    for (let c = tree.firstChild[0]; c >= 0; c = tree.nextSibling[c]) roots.push(c);
    const list = clearables(tree, roots);
    const sum = (risk: string): number => list.filter((c) => c.risk === risk).reduce((a, c) => a + c.bytes, 0);
    expect(sum("probably_safe")).toBeGreaterThan(0); // the demo has both kinds
    expect(sum("safe")).toBeGreaterThan(0);
    expect(f.freeable).toBe(sum("safe"));
    expect(f.lookFirst).toBe(sum("probably_safe"));
    expect(f.freeableCount).toBe(list.filter((c) => c.risk === "safe").length);
    expect(f.lookFirstCount).toBe(list.filter((c) => c.risk === "probably_safe").length);
  });

  it("only calls apps unused when Windows recorded a start over six months ago", () => {
    for (const c of f.unused) {
      const last = tree.owners[c.owner].last_used ?? 0;
      expect(last).toBeGreaterThan(0);
      expect(now - last).toBeGreaterThan(UNUSED_SECS);
    }
    expect(f.unusedBytes).toBe(f.unused.reduce((a, c) => a + c.bytes, 0));
    // An app with no recorded start is never called unused.
    const unknown = appCards(tree).filter((c) => !tree.owners[c.owner].last_used);
    for (const c of unknown) expect(f.unused.some((u) => u.owner === c.owner)).toBe(false);
  });

  it("splits the space into buckets that add up", () => {
    const sum = Object.values(f.buckets).reduce((a, b) => a + b, 0);
    expect(sum).toBe(f.total);
  });

  it("says where in a few words", () => {
    expect(shortPlace("C:\\Games\\Genshin Impact game")).toBe("C:\\Games");
    expect(shortPlace("C:\\Users\\me\\AppData\\Local\\Discord")).toBe("AppData");
    expect(shortPlace("D:\\")).toBe("D:");
  });

  it("answers Can I delete it? cautiously", () => {
    expect(canDelete("safe", true).tone).toBe("safe");
    expect(canDelete("safe", false).tone).toBe("none"); // shown only, never offered: hands off
    expect(canDelete("probably_safe", true).tone).toBe("probably_safe");
    expect(canDelete("dont_touch", true).tone).toBe("dont_touch");
    expect(canDelete(null, false).text).toMatch(/hands off/);
  });
});

describe("Free space on Home (F02, D155)", () => {
  const GB = 1e9;
  const drive = { root: "C:\\", total: 237 * GB, free: 12 * GB };

  it("splits the drive into free, not looked at, and what the scan counted", () => {
    const p = driveParts(drive, 200 * GB);
    expect(p.free).toBe(12 * GB);
    expect(p.unseen).toBe(25 * GB);
    expect(200 * GB + p.unseen + p.free).toBe(drive.total);
  });

  it("shows removed items kept on the drive as their own part (D156)", () => {
    const p = driveParts(drive, 200 * GB, 10 * GB);
    expect(p.waiting).toBe(10 * GB);
    expect(p.unseen).toBe(15 * GB);
    expect(200 * GB + p.waiting + p.unseen + p.free).toBe(drive.total);
    // Never more than the drive has outside the scan.
    expect(driveParts(drive, 220 * GB, 10 * GB).waiting).toBe(5 * GB);
  });

  it("never shows a negative 'not looked at' when the scan counted more than Windows", () => {
    expect(driveParts(drive, 230 * GB).unseen).toBe(0);
    expect(driveParts({ ...drive, free: -1 }, 0).free).toBe(0);
  });

  it("knows the drive only when everything scanned is on one drive", () => {
    expect(driveOf(["C:\\"])).toBe("C:\\");
    expect(driveOf(["c:\\Users\\me", "C:\\Games"])).toBe("C:\\");
    expect(driveOf(["C:\\Users", "D:\\Games"])).toBeNull();
    expect(driveOf(["\\\\server\\share"])).toBeNull();
    expect(driveOf([])).toBeNull();
  });

  it("tells a whole drive from a folder on it", () => {
    expect(wholeDrive(["C:\\"])).toBe(true);
    expect(wholeDrive(["D:"])).toBe(true);
    expect(wholeDrive(["C:\\Users\\me"])).toBe(false);
    expect(wholeDrive(["C:\\", "D:\\"])).toBe(false);
  });
});

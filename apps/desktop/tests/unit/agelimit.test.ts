import { describe, expect, it } from "vitest";
import { clearables } from "../../src/core/apps";
import { buildTree } from "../../src/core/build";
import { attach, detach, eligibility, going } from "../../src/core/cleanup";
import { checkView } from "../../src/core/format";
import type { Tree } from "../../src/core/tree";
import { LiveTree } from "../../src/live";

// "Older than N days" findings (D157): the page shows, and takes out of the picture, only the old
// files. The desktop app's Rust side is what enforces it on the disk.

const NOW = 1_800_000_000;
const DAY = 86_400;
const LOCAL = "C:\\Users\\bob\\AppData\\Local";

/** name, parent, kind (0 file, 1 folder), size, age in days (null: time unknown) */
type Row = [string, number, number, number, number | null];
const ROWS: Row[] = [
  ["This PC", -1, 1, 0, null],
  ["C:\\", 0, 1, 0, null],
  ["Users", 1, 1, 0, null],
  ["bob", 2, 1, 0, null],
  ["AppData", 3, 1, 0, null],
  ["Local", 4, 1, 0, null],
  ["Temp", 5, 1, 0, null],
  ["old.tmp", 6, 0, 100, 30],
  ["today.docx", 6, 0, 900, 0],
  ["mixed", 6, 1, 0, null],
  ["old.tmp", 9, 0, 20, 7],
  ["new.tmp", 9, 0, 40, 6],
  ["allold", 6, 1, 0, null],
  ["a.tmp", 12, 0, 1, 50],
  ["b.tmp", 12, 0, 2, 60],
  ["undated.tmp", 6, 0, 5000, null],
  ["D3DSCache", 5, 1, 0, null],
  ["new.bin", 16, 0, 70, 0],
];

function view(limit: unknown = 7): unknown {
  const mark = (node: number, bytes: number, extra: object = {}): object => ({
    node, risk: "safe", source: "rule", title: "t", reason: "temp_files", detail: "d", evidence: [], offered: true, bytes, ...extra,
  });
  return {
    schema: "dc-view", schema_version: 1, created_unix: NOW, roots: ["C:\\"], categories: ["other"],
    nodes: {
      name: ROWS.map((r) => r[0]), parent: ROWS.map((r) => r[1]), kind: ROWS.map((r) => r[2]), size: ROWS.map((r) => r[3]),
      mtime: ROWS.map((r) => (r[4] === null ? 0 : NOW - r[4] * DAY)), flags: ROWS.map(() => 0), cat: ROWS.map(() => -1),
    },
    owners: [], assignments: [],
    marks: [mark(6, 123, { min_age_days: limit }), mark(16, 70)],
  };
}

const load = (): Tree => buildTree(checkView(view()));
const at = (t: Tree, p: string): number => {
  for (let i = 1; i < t.n; i++) if (t.path(i) === p) return i;
  throw new Error(`not found: ${p}`);
};

describe("findings with an age limit", () => {
  it("count and take only the files past the limit", () => {
    const t = load();
    const temp = at(t, `${LOCAL}\\Temp`);
    const g = going(t, temp);
    expect(g.bytes).toBe(123); // 100 + 20 + 1 + 2, not today's, the 6-day-old or the undated one
    // A folder whose files are all old goes in one piece.
    expect(g.nodes.map((i) => t.path(i)).sort()).toEqual([`${LOCAL}\\Temp\\allold`, `${LOCAL}\\Temp\\mixed\\old.tmp`, `${LOCAL}\\Temp\\old.tmp`]);
    expect(clearables(t, [1]).map((c) => c.bytes)).toEqual([123, 70]);
  });

  it("a rule without an age limit still means the whole folder", () => {
    const t = load();
    const cache = at(t, `${LOCAL}\\D3DSCache`);
    expect(going(t, cache)).toEqual({ nodes: [cache], bytes: 70 });
  });

  it("a finding without a limit inside a folder with one keeps that folder's limit", () => {
    const v = view() as { marks: object[] };
    v.marks.push({ ...v.marks[1], node: 9, bytes: 60 }); // Temp\\mixed, found by a cache rule
    const t = buildTree(checkView(v));
    const mixed = at(t, `${LOCAL}\\Temp\\mixed`);
    expect(t.marks[t.mark[mixed]].min_age_days).toBeUndefined();
    expect(going(t, mixed).bytes).toBe(20);
    expect(eligibility(t, at(t, `${LOCAL}\\Temp\\mixed\\new.tmp`))).toMatchObject({ group: "never", why: expect.stringContaining("7 days") });
  });

  it("a newer file picked on its own is not offered, and says why", () => {
    const t = load();
    expect(eligibility(t, at(t, `${LOCAL}\\Temp\\today.docx`))).toMatchObject({ group: "never", why: expect.stringContaining("7 days") });
    expect(eligibility(t, at(t, `${LOCAL}\\Temp\\undated.tmp`)).group).toBe("never");
    expect(eligibility(t, at(t, `${LOCAL}\\Temp\\old.tmp`)).group).toBe("safe");
    expect(eligibility(t, at(t, `${LOCAL}\\Temp\\mixed`)).group).toBe("safe");
  });

  it("after removing, the newer files are still in the picture; undo puts the rest back", () => {
    const t = load();
    const temp = at(t, `${LOCAL}\\Temp`);
    const before = { all: t.agg[0], temp: t.agg[temp], files: t.files[temp] };
    const gone = going(t, temp).nodes;
    for (const i of gone) detach(t, i);
    expect(t.agg[temp]).toBe(900 + 40 + 5000);
    expect(t.files[temp]).toBe(3);
    for (const i of gone) attach(t, i);
    expect({ all: t.agg[0], temp: t.agg[temp], files: t.files[temp] }).toEqual(before);
  });

  it("refuses a scan file whose age limit makes no sense", () => {
    for (const bad of [0, -7, 1.5, "7", null, 4000]) expect(() => checkView(view(bad)), String(bad)).toThrow();
  });
});

describe("Don't-touch files inside an \"older than N days\" folder (D159)", () => {
  /** The same scan, with a mark that says to leave the file `node` alone. */
  const kept = (node: number, extra: object = {}): Tree => {
    const v = view() as { marks: object[] };
    v.marks.push({ node, risk: "dont_touch", source: "rule", title: "Saved logins", reason: "user_content", detail: "rule x", evidence: [], offered: false, bytes: 1, ...extra });
    return buildTree(checkView(v));
  };

  it("stay out of what goes, and out of its size", () => {
    const t = kept(7); // Temp\\old.tmp, 100 bytes, old enough to go otherwise
    const g = going(t, at(t, `${LOCAL}\\Temp`));
    expect(g.bytes).toBe(23);
    expect(g.nodes.map((i) => t.path(i))).not.toContain(`${LOCAL}\\Temp\\old.tmp`);
    expect(clearables(t, [1]).map((c) => c.bytes)).toEqual([70, 23]);
  });

  it("a folder holding one is not \"all old\": its other files go one by one", () => {
    const t = kept(13); // Temp\\allold\\a.tmp
    const paths = going(t, at(t, `${LOCAL}\\Temp`)).nodes.map((i) => t.path(i));
    expect(paths).not.toContain(`${LOCAL}\\Temp\\allold`);
    expect(paths).toContain(`${LOCAL}\\Temp\\allold\\b.tmp`);
    expect(paths).not.toContain(`${LOCAL}\\Temp\\allold\\a.tmp`);
  });

  it("the same for a file that was refused, and for everything in a folder marked so", () => {
    const refused = kept(13, { source: "refused", bytes: 0 });
    expect(going(refused, at(refused, `${LOCAL}\\Temp`)).bytes).toBe(122);
    const folder = kept(12);
    expect(going(folder, at(folder, `${LOCAL}\\Temp`)).bytes).toBe(120);
  });

  it("cannot be picked on their own, wherever the folder is", () => {
    const t = kept(7);
    expect(eligibility(t, at(t, `${LOCAL}\\Temp\\old.tmp`))).toMatchObject({ group: "never", why: expect.stringContaining("Saved logins") });
    // On another drive, where "your own files" would otherwise be allowed.
    const v = view() as { marks: object[]; nodes: { name: string[] }; roots: string[] };
    v.nodes.name.splice(1, 5, "D:\\", "SteamLibrary", "steamapps", "downloading", "x");
    v.marks.push({ node: 7, risk: "dont_touch", source: "rule", title: "Your saves", reason: "user_content", detail: "", evidence: [], offered: false, bytes: 100 });
    const d = buildTree(checkView(v));
    expect(eligibility(d, 7).group).toBe("never");
  });

  it("whatever is not offered stays too, and a folder stands for everything in it, as in Rust (kept_inside)", () => {
    const notOffered = kept(7, { risk: "probably_safe" });
    expect(going(notOffered, at(notOffered, `${LOCAL}\\Temp`)).bytes).toBe(23);
  });

  it("stay as well when the folder has no age limit", () => {
    const T = `${LOCAL}\\Temp`;
    const v = view() as { marks: { node: number; min_age_days?: number }[] };
    for (const m of v.marks) delete m.min_age_days;
    const whole = buildTree(checkView(v));
    expect(going(whole, at(whole, T)).nodes).toEqual([at(whole, T)]);
    (v.marks as object[]).push({ node: 12, risk: "dont_touch", source: "refused", title: "Keep", reason: "user_content", detail: "", evidence: [], offered: false, bytes: 0 });
    const t = buildTree(checkView(v));
    const g = going(t, at(t, T));
    const paths = g.nodes.map((i) => t.path(i));
    expect(paths).not.toContain(T);
    expect(paths.some((p) => p.startsWith(`${T}\\allold`))).toBe(false);
    expect(paths).toContain(`${T}\\old.tmp`);
    expect(g.bytes).toBe(t.agg[at(t, T)] - t.agg[12]);
  });

  it("work the same for a live scan", () => {
    const lt = new LiveTree("C:\\");
    const entry = (name: string, kind: number, size = 0): object => ({ name, kind, size, mtime: kind ? 0 : 1000, flags: 0, cat: -1 });
    lt.add([
      { dir: "C:\\", entries: [entry("Temp", 1)] },
      { dir: "C:\\Temp", entries: [entry("a.tmp", 0, 10), entry("keep.db", 0, 5)] },
    ] as Parameters<LiveTree["add"]>[0]);
    const m = { source: "rule" as const, reason: "r", detail: "", evidence: [], bytes: 0 };
    lt.finish({
      status: "complete", errors: 0, files: 0, dirs: 0, bytes_on_disk: 0, apps_known: true, owners: [], assignments: [], uncounted: [],
      marks: [
        { ...m, path: "C:\\Temp", risk: "safe", title: "Temp", offered: true, min_age_days: 7 },
        { ...m, path: "C:\\Temp\\keep.db", risk: "dont_touch", title: "Keep", offered: false },
      ],
    });
    expect(going(lt.tree, lt.find("C:\\Temp")).bytes).toBe(10);
  });

  it("a file put there today is not old, whatever its last change says (D165)", () => {
    const lt = new LiveTree("C:\\");
    const now = Math.floor(Date.now() / 1000);
    const entry = (name: string, kind: number, made?: number): object => ({ name, kind, size: kind ? 0 : 10, mtime: kind ? 0 : 1000, made, flags: 0, cat: -1 });
    lt.add([
      { dir: "C:\\", entries: [entry("Temp", 1)] },
      { dir: "C:\\Temp", entries: [entry("setup.dll", 0, now - DAY), entry("unpacked-long-ago.dll", 0, now - 8 * DAY), entry("a.tmp", 0)] },
    ] as Parameters<LiveTree["add"]>[0]);
    lt.finish({
      status: "complete", errors: 0, files: 0, dirs: 0, bytes_on_disk: 0, apps_known: true, owners: [], assignments: [], uncounted: [],
      marks: [{ source: "rule", reason: "r", detail: "", evidence: [], bytes: 0, path: "C:\\Temp", risk: "safe", title: "Temp", offered: true, min_age_days: 7 }],
    });
    const g = going(lt.tree, lt.find("C:\\Temp"));
    expect(g.nodes.map((i) => lt.tree.names[i]).sort()).toEqual(["a.tmp", "unpacked-long-ago.dll"]);
    const fresh = eligibility(lt.tree, lt.find("C:\\Temp\\setup.dll"));
    expect([fresh.group, fresh.why]).toEqual(["never", "it was put here less than 7 days ago; only older files are removed here"]);
  });
});

/** Saved games never go, not even where a rule finds them (D163; the same cases as dc-api's age_limit.rs). */
describe("saved games inside a finding", () => {
  it("cannot be picked, and keep a folder that would go whole", () => {
    const rows: Row[] = [...ROWS.slice(0, 16),
      ["D3DSCache", 5, 1, 0, null], ["SaveGames", 16, 1, 0, null], ["1", 17, 0, 70, 30],
      ["Game", 6, 1, 0, null], ["saves", 19, 1, 0, null], ["1.sav", 20, 0, 40, 30], ["Saves2", 19, 1, 0, null], ["1.sav", 22, 0, 7, 30]];
    const v = view() as { nodes: Record<string, unknown> };
    v.nodes = {
      name: rows.map((r) => r[0]), parent: rows.map((r) => r[1]), kind: rows.map((r) => r[2]), size: rows.map((r) => r[3]),
      mtime: rows.map((r) => (r[4] === null ? 0 : NOW - r[4] * DAY)), flags: rows.map(() => 0), cat: rows.map(() => -1),
    };
    const t = buildTree(checkView(v));
    for (const never of ["Temp\\Game\\saves", "Temp\\Game\\saves\\1.sav", "D3DSCache", "D3DSCache\\SaveGames"]) {
      const e = eligibility(t, at(t, `${LOCAL}\\${never}`));
      expect([e.group, e.why.includes("saved games")], never).toEqual(["never", true]);
    }
    for (const fine of ["Temp", "Temp\\Game\\Saves2\\1.sav"]) expect(eligibility(t, at(t, `${LOCAL}\\${fine}`)).group, fine).toBe("safe");
  });
});

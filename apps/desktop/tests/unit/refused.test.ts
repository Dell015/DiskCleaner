import { describe, expect, it } from "vitest";
import cleanupRs from "../../../../crates/dc-api/src/cleanup.rs?raw";
import list from "../../../../crates/dc-protected/src/list.rs?raw";
import own from "../../../../crates/dc-protected/src/own.rs?raw";
import { clearables } from "../../src/core/apps";
import { buildTree } from "../../src/core/build";
import { eligibility, KEPT_LIST, notYourOwn } from "../../src/core/cleanup";
import { checkView, FLAG } from "../../src/core/format";
import { makeDemo } from "../../src/core/demo";
import { LiveTree } from "../../src/live";

// The demo must not offer what the real app refuses (D159). The real list is read from the Rust
// source, so a place added there is checked here too.

interface Row { pattern: string; parts: string[]; scope: string; id: string; why: string }
const row = (pattern: string, scope: string, id: string, why: string): Row => ({ pattern, parts: pattern.toLowerCase().split("\\"), scope, id, why });
const texts = new Map([...list.matchAll(/const (\w+): &str =\s*"([^"]+)";/g)].map((m) => [m[1], m[2]]));
const rows: Row[] = [
  ...[...list.matchAll(/\(\s*r"([^"]+)",\s*(Subtree|SelfOnly|AnyDepth),\s*"([^"]+)",\s*(?:"([^"]+)"|(\w+)),?\s*\)/g)].map((m) => row(m[1], m[2], m[3], m[4] ?? texts.get(m[5]) ?? "?")),
  // Synced folders, written shorter there: in the user's folder, or at the top of a drive.
  ...[...list.matchAll(/^\s*(in_home|on_drive)!\("([^"]+)", "([^"]+)"\),/gm)].map((m) =>
    row(`${m[1] === "in_home" ? "*:\\users\\*\\" : "*:\\"}${m[2]}`, "Subtree", "synced_folder", `your ${m[3]} folder (removing something here also deletes it on all your devices)`)),
];
const one = (pattern: string, name: string): boolean =>
  new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name);

/** Does the protected list refuse this path? */
function refused(path: string): boolean {
  const at = path.toLowerCase().split("\\").filter(Boolean);
  return rows.some(({ parts, scope }) => {
    if (scope === "AnyDepth") return at.some((c) => one(parts[0], c));
    if (scope === "SelfOnly" ? at.length !== parts.length : at.length < parts.length) return false;
    return parts.every((p, i) => one(p, at[i]));
  });
}

describe("the demo offers only what the real app would", () => {
  const tree = buildTree(checkView(makeDemo(20_000, 42, 1_762_000_000)));

  it("reads the protected list", () => {
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.filter((r) => r.why === "?")).toEqual([]);
    expect(refused("D:\\Mi unidad (2)\\a")).toBe(true);
    expect(refused("C:\\Windows\\Temp")).toBe(true);
    expect(refused("C:\\Users\\demo\\AppData\\Local\\Temp")).toBe(false);
    expect(refused("C:\\Users\\demo\\AppData\\Local")).toBe(true);
    expect(refused("C:\\x\\box.vhdx")).toBe(true);
  });

  it("offers nothing on the protected list, and nothing holding something on it", () => {
    const offered = tree.marks.filter((m) => m.offered);
    expect(offered.length).toBeGreaterThan(5);
    for (const m of offered) {
      expect(refused(tree.path(m.node)), tree.path(m.node)).toBe(false);
      const stack = [m.node];
      while (stack.length) {
        const i = stack.pop() as number;
        expect(tree.flags[i] & (FLAG.link | FLAG.cloud | FLAG.hardlink), tree.path(i)).toBe(0);
        for (const c of tree.children(i)) {
          if (refused(tree.path(c))) throw new Error(`${tree.path(m.node)} holds ${tree.path(c)}`);
          stack.push(c);
        }
      }
    }
  });

  it("everything it offers can be picked", () => {
    const list = clearables(tree, [1]);
    expect(list.length).toBeGreaterThan(5);
    for (const c of list) expect(eligibility(tree, c.node).group, tree.path(c.node)).toBe(c.risk);
  });

  it("a scan file that offers something in the Windows folder is not believed", () => {
    const v = makeDemo(2_000);
    const node = v.nodes.name.indexOf("SoftwareDistribution");
    v.marks.push({ node, risk: "safe", source: "rule", title: "x", reason: "x", detail: "", evidence: [], offered: true, bytes: 1 });
    expect(eligibility(buildTree(checkView(v)), node).group).toBe("never");
  });
});

/** A scan of `C:\` made from full paths (a name with a dot is a file), like `scan_of` in Rust. */
function scanOf(paths: string[], marks: object[] = [], flags: Record<string, number> = {}): { tree: ReturnType<typeof buildTree>; at: (path: string) => number } {
  const name = ["This PC", "C:\\"];
  const parent = [-1, 0];
  const kind = [1, 1];
  const seen = new Map<string, number>();
  for (const path of paths) {
    let up = 1;
    let soFar = "C:";
    for (const part of path.replace(/^C:\\/, "").split("\\")) {
      soFar += `\\${part}`;
      let i = seen.get(soFar);
      if (i === undefined) {
        i = name.length;
        seen.set(soFar, i);
        name.push(part);
        parent.push(up);
        kind.push(part.includes(".") && part !== ".git" ? 0 : 1);
      }
      up = i;
    }
  }
  const at = (path: string): number => {
    const i = seen.get(path);
    if (i === undefined) throw new Error(path);
    return i;
  };
  const tree = buildTree(checkView({
    schema: "dc-view", schema_version: 1, roots: ["C:\\"], categories: [],
    nodes: { name, parent, kind, size: kind.map((k) => (k === 0 ? 10 : 0)), mtime: kind.map(() => 1000), flags: name.map(() => 0), cat: name.map(() => -1) },
    owners: [], assignments: [],
    marks: marks.map((m) => ({ risk: "safe", source: "rule", title: "Temp", reason: "temp_files", detail: "", evidence: [], offered: true, bytes: 1, ...m, node: at((m as { path: string }).path) })),
  }));
  for (const [p, f] of Object.entries(flags)) tree.flags[at(p)] |= f;
  return { tree, at };
}

describe("the page refuses what Rust refuses, for the same reasons (F06, F07)", () => {
  const ids: string[] = /LOOKS_LIKE_YOUR_OWN[^=]*=\s*\[([^\]]+)\]/.exec(own)?.[1].match(/\w+/g) ?? [];
  /** The text of a Rust list of paths that starts after `start`. */
  const paths = (source: string, start: string): string[] => {
    const from = source.indexOf(start);
    expect(from, start).toBeGreaterThan(0);
    return [...source.slice(from, source.indexOf("]", from + start.length)).matchAll(/r?"([^"]*)"/g)].map((m) => m[1]);
  };

  it("holds the same names and reasons as the protected list", () => {
    expect(ids.length).toBe(4);
    // Files Windows keeps at the top of a drive too: they are big, and easy to tick in Files.
    const atTop = (r: Row): boolean => r.scope === "SelfOnly" && (r.id === "system_file" || r.id === "boot");
    expect(rows.filter(atTop).length).toBe(5);
    const rust = rows.filter((r) => ids.includes(r.id) || r.scope === "AnyDepth" || atTop(r)).map((r) => [r.pattern, r.why]);
    expect(rust.length).toBeGreaterThan(70);
    expect(KEPT_LIST.map((r) => [...r]).sort()).toEqual(rust.sort());
  });

  it("nothing on the protected list can be ticked in Files", () => {
    const own = new Set(ids);
    for (const r of rows) {
      if (r.scope === "AnyDepth" && !own.has(r.id) && !/^[.$a-z]/.test(r.pattern)) continue;
      const path = (r.scope === "AnyDepth" ? `C:\\Things\\${r.pattern}` : r.pattern).replace(/^\*:/, "C:").replace("\\users\\*", "\\users\\me").replace(/\*/g, "x");
      if (path === "C:" || path === "C:\\" || !path.startsWith("C:\\")) continue;
      const { tree, at } = scanOf([path]);
      expect(eligibility(tree, at(path)).group, path).toBe("never");
    }
  });

  it("agrees on the example paths of dc_protected::not_your_own", () => {
    const yes = paths(own, "for own in [");
    const no = paths(own, "for never in [");
    expect(yes.length).toBeGreaterThanOrEqual(4);
    expect(no.length).toBeGreaterThanOrEqual(18);
    for (const p of yes) expect(notYourOwn(p), p).toBeNull();
    for (const p of no) expect(notYourOwn(p), p).not.toBeNull();
  });

  it("agrees on the example paths of dc_api::cleanup, also for a folder that holds one", () => {
    const test = cleanupRs.slice(cleanupRs.indexOf("fn synced_folders_mail_passwords_virtual_computers_and_saves_cannot_be_picked"));
    const { tree, at } = scanOf(paths(test, "scan_of(&["));
    const cases = [...test.slice(0, test.indexOf("] {")).matchAll(/\(r"([^"]+)", "([^"]+)"\)/g)].map((m) => [m[1], m[2]]);
    expect(cases.length).toBeGreaterThanOrEqual(14);
    for (const [path, words] of cases) {
      const e = eligibility(tree, at(`C:\\Users\\me\\${path}`));
      expect(e.group, path).toBe("never");
      expect(e.why, path).toContain(words);
    }
    // A folder that is only called "box" is still the person's own.
    expect(eligibility(tree, at("C:\\Users\\me\\Downloads\\box")).group).toBe("your_call");
  });

  it("a folder holding a repository, a virtual disk or a hard link cannot be picked whole", () => {
    const D = "C:\\Users\\me\\Downloads";
    const { tree, at } = scanOf([`${D}\\old\\proj\\.git\\HEAD`, `${D}\\vms\\box.VHDX`, `${D}\\other\\notes.txt`, "C:\\Tools\\linked\\a.bin"], [], { "C:\\Tools\\linked\\a.bin": FLAG.hardlink });
    for (const p of [D, `${D}\\old`, `${D}\\old\\proj`, `${D}\\vms`]) expect(eligibility(tree, at(p)), p).toMatchObject({ group: "never", why: expect.stringContaining("something inside it is protected") });
    for (const p of ["C:\\Tools", "C:\\Tools\\linked", "C:\\Tools\\linked\\a.bin"]) expect(eligibility(tree, at(p)), p).toMatchObject({ group: "never", why: expect.stringContaining("more than one name") });
    expect(eligibility(tree, at(`${D}\\other`)).group).toBe("your_call");
  });

  it("what cannot be picked is not counted as \"can go\"", () => {
    const T = "C:\\Users\\me\\AppData\\Local\\Temp";
    const mark = { path: T, min_age_days: 7 };
    const plain = scanOf([`${T}\\a.tmp`], [mark]);
    expect(eligibility(plain.tree, plain.at(T)).group).toBe("safe");
    expect(clearables(plain.tree, [1]).length).toBe(1);
    const held = scanOf([`${T}\\a.tmp`, `${T}\\keys\\all.kdbx`], [mark]);
    expect(eligibility(held.tree, held.at(T))).toMatchObject({ group: "never", why: expect.stringContaining("your saved passwords") });
    expect(clearables(held.tree, [1])).toEqual([]);
    // Saved games stay out of "your own files" only: a cache folder called "saves" may still go, as in Rust.
    const saves = scanOf([`${T}\\saves\\a.tmp`], [mark]);
    expect(eligibility(saves.tree, saves.at(T)).group).toBe("safe");
  });

  it("is found in a scan that is still coming in", () => {
    const D = "C:\\Users\\me\\Downloads";
    const lt = new LiveTree("C:\\");
    const add = (dir: string, name: string, kind: number): number => lt.add([{ dir, entries: [{ name, kind, size: 5, mtime: 0, flags: 0, cat: -1 }] }]);
    add("C:\\", "Users", 1);
    add("C:\\Users", "me", 1);
    add("C:\\Users\\me", "Downloads", 1);
    add(D, "new", 1);
    const folder = lt.find(`${D}\\new`);
    expect(eligibility(lt.tree, folder).group).toBe("your_call");
    add(`${D}\\new`, "Mail.OST", 0);
    expect(eligibility(lt.tree, folder)).toMatchObject({ group: "never", why: expect.stringContaining("mailbox") });
  });
});

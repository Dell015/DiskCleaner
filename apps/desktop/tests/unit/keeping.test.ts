import { beforeEach, describe, expect, it, vi } from "vitest";
import { whose } from "../../src/core/apps";
import { buildTree } from "../../src/core/build";
import { askFirst, biggestNames, daysLeft, deletedText, heldNames, inUseNote, keptDays, renamedText, titleWithOwner } from "../../src/core/cleanup";
import { checkView } from "../../src/core/format";
import { makeDemo } from "../../src/core/demo";
import { date } from "../../src/core/util";
import { emptyCleanup, emptyExpired, expiredCleanups, listCleanups, pretendDeleted, pretendInUse, removeItems, usePretendCleaning } from "../../src/platform";

const DAY = 86_400;

describe("how long a removal is kept (D159)", () => {
  it("is the longer of its own time and the setting, never shorter than was promised", () => {
    expect(keptDays(30, 7)).toBe(30); // the setting was lowered later: the promise holds
    expect(keptDays(7, 30)).toBe(30); // raised: older ones wait longer too
    expect(keptDays(14, 14)).toBe(14);
    expect(keptDays(null, 14)).toBe(14); // an older removal has no time of its own
    expect(keptDays(undefined, 14)).toBe(14);
    expect(keptDays(Number.NaN, 14)).toBe(14);
    expect(daysLeft(0, keptDays(30, 7), 10 * DAY)).toBe(20);
  });
});

describe("the browser's pretend engine keeps the same rules", () => {
  const pick = (path: string) => ({ path, checked: true, understood: true });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    usePretendCleaning((p) => ({ group: "safe", why: "t", bytes: p.length * 100, isDir: true }));
    return () => vi.useRealTimers();
  });
  const later = (days: number): void => void vi.setSystemTime(1_800_000_000_000 + days * DAY * 1000);

  it("remembers the days each removal was promised", async () => {
    await removeItems([pick("C:\\a")], () => undefined, 30);
    await removeItems([pick("C:\\b")], () => undefined, 7);
    expect((await listCleanups()).map((c) => c.keep_days)).toEqual([7, 30]);
  });

  it("a shorter setting never deletes an earlier removal sooner; a longer one keeps it longer", async () => {
    await removeItems([pick("C:\\a")], () => undefined, 30);
    later(10);
    expect(await expiredCleanups(7)).toEqual([]);
    const id = (await listCleanups())[0].id;
    expect(await emptyExpired(7, [id])).toEqual({ emptied: [], failed: [] });
    later(31);
    expect(await expiredCleanups(60)).toEqual([]);
    expect((await expiredCleanups(7)).map((c) => c.id)).toEqual([id]);
    expect((await emptyExpired(7, [id])).emptied).toEqual([[id, 400]]);
  });

  it("an older removal without its own time follows the setting", async () => {
    await removeItems([pick("C:\\a")], () => undefined, 30);
    (await listCleanups())[0].keep_days = null;
    later(10);
    expect((await expiredCleanups(7)).length).toBe(1);
    expect((await expiredCleanups(14)).length).toBe(0);
  });

  it("what is in use stays held when a removal is deleted for good", async () => {
    await removeItems([pick("C:\\a"), pick("C:\\bb")], () => undefined, 30);
    pretendInUse(["C:\\bb"]);
    const [c] = await listCleanups();
    expect(await emptyCleanup(c.id)).toBe(400);
    expect((await listCleanups())[0].items.map((i) => i.state)).toEqual(["emptied", "held"]);
    expect(pretendDeleted()).toBe(400);
    pretendInUse([]);
    expect(await emptyCleanup(c.id)).toBe(500);
  });

  it("fails like the real engine when nothing could be deleted", async () => {
    await removeItems([pick("C:\\a")], () => undefined, 30);
    pretendInUse(["C:\\a"]);
    const [c] = await listCleanups();
    await expect(emptyCleanup(c.id)).rejects.toThrow(/could not be deleted/);
  });
});

describe("saying what was deleted for good", () => {
  it("says plainly when something could not be deleted and is still kept", () => {
    const GB = 1024 ** 3;
    expect(deletedText(2 * GB, 2 * GB)).toBe("Deleted for good: 2.00 GB freed.");
    const part = deletedText(3 * GB, 2 * GB);
    expect(part).toContain("2.00 GB freed");
    expect(part).toContain("1.00 GB could not be deleted");
    expect(part).toContain("still in the Removed tab");
    // More than was held (sizes read twice): nothing is left.
    expect(deletedText(2 * GB, 3 * GB)).not.toContain("could not");
  });
});

describe("the names shown before Delete for good (F04)", () => {
  const item = (name: string, bytes: number) => ({ original: `C:\\Users\\me\\${name}`, bytes });
  it("are the five biggest, and how many more", () => {
    const items = [item("a", 1), item("b", 9), item("c", 5), item("d", 7), item("e", 3), item("f", 2), item("g", 8)];
    expect(biggestNames(items)).toEqual({ names: ["b", "g", "d", "c", "e"], more: 2 });
    expect(items[0].original.endsWith("a")).toBe(true); // the list itself keeps its order
  });
  it("say whose it is when the folder's own name does not", () => {
    const L = "C:\\Users\\me\\AppData\\Local";
    const at = (original: string) => biggestNames([{ original, bytes: 1 }]).names[0];
    expect(at(`${L}\\Spotify\\Cache`)).toBe("Cache (Spotify)");
    expect(at(`${L}\\Microsoft\\Teams\\Cache`)).toBe("Cache (Teams)");
    expect(at(`${L}\\npm-cache`)).toBe("npm-cache");
    expect(at(`${L}\\Temp`)).toBe("Temp");
    expect(at("C:\\ProgramData\\AnyDesk")).toBe("AnyDesk");
    expect(at("D:\\films\\holiday.mp4")).toBe("holiday.mp4");
  });
  it("are all of them when there are five or fewer", () => {
    expect(biggestNames([item("a", 1), item("b", 2)])).toEqual({ names: ["b", "a"], more: 0 });
    expect(biggestNames([])).toEqual({ names: [], more: 0 });
  });
});

describe("a computer clock that may be wrong", () => {
  const now = 1_800_000_000;
  it("asks before deleting old removals when Rhizome was not open for a week, or time went backwards", () => {
    expect(askFirst(now - DAY, now)).toBe(false);
    expect(askFirst(now - 7 * DAY, now)).toBe(false);
    expect(askFirst(now - 7 * DAY - 1, now)).toBe(true);
    expect(askFirst(now + 60, now)).toBe(true);
  });
  it("asks when it is not known when Rhizome was last open", () => {
    for (const v of [null, 0, -5, Number.NaN]) expect(askFirst(v, now), String(v)).toBe(true);
  });
});

describe("plain words on Free up space", () => {
  it("says which things are usually in use (F14)", () => {
    expect(inUseNote("thumbnail_cache")).toMatch(/usually/);
    expect(inUseNote("temp_files")).toMatch(/skipped/);
    expect(inUseNote("browser_cache")).toMatch(/browser/);
    expect(inUseNote("leftover_known_app_removed")).toBe("");
  });

  it("says whose it is, because the path is out of sight (F10)", () => {
    const tree = buildTree(checkView(makeDemo(2_000)));
    const find = (p: string): number => {
      for (let i = 1; i < tree.n; i++) if (tree.path(i) === p) return i;
      throw new Error(p);
    };
    const L = "C:\\Users\\demo\\AppData\\Local";
    expect(whose(tree, find(`${L}\\Discord\\Cache`))).toBe("Discord"); // its owner
    expect(whose(tree, find("C:\\Users\\demo\\AppData\\Roaming\\Norton\\logs"))).toBe("Norton"); // the folder it is in
    expect(whose(tree, find(`${L}\\Temp`))).toBe("");
    expect(whose(tree, find(`${L}\\npm-cache`))).toBe("");
    expect(whose(tree, find("C:\\Tools\\Rufus"))).toBe("");
  });

  it("a missing date is a dash, not \"unknown\" (F21)", () => {
    expect(date(0)).toBe("—");
    expect(date(1_762_000_000)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("a clean-up row's title", () => {
  it("says whose it is, once", () => {
    expect(titleWithOwner("Cache", "Spotify")).toBe("Cache (Spotify)");
    expect(titleWithOwner("Discord cache", "discord")).toBe("Discord cache");
    expect(titleWithOwner("Temp files", "")).toBe("Temp files");
    expect(titleWithOwner("Chrome cache", "Google Chrome")).toBe("Chrome cache");
    expect(titleWithOwner("Old installers", "VLC")).toBe("Old installers (VLC)");
  });

  it("stays the item's name after it is removed", () => {
    const at = (original: string, title: string, group = "safe") => ({ original, title, group });
    const L = "C:\\Users\\me\\AppData\\Local";
    expect(heldNames([at(`${L}\\Google\\Chrome\\User Data\\Default\\Cache\\Cache_Data`, "Chrome cache"), at(`${L}\\Temp`, "Your temporary files")])).toEqual(["Chrome cache", "Your temporary files"]);
    // Two with one title: the app tells them apart.
    expect(heldNames([at(`${L}\\Spotify\\logs`, "Old logs"), at(`${L}\\Discord\\logs`, "Old logs", "probably_safe")])).toEqual(["Old logs (Spotify)", "Old logs (Discord)"]);
    // The person's own files keep their own names.
    expect(heldNames([at("C:\\Users\\me\\Downloads\\film.mkv", "Your own file", "your_call")])).toEqual(["film.mkv"]);
  });
});

describe("things picked inside a clean-up", () => {
  const at = (original: string, title: string): { original: string; title: string; group: string } => ({ original, title, group: "safe" });

  it("never share one name in the Removed tab", () => {
    const T = "C:\\Users\\me\\AppData\\Local\\Temp";
    expect(heldNames([at(`${T}\\old`, ""), at(`${T}\\mixed`, "")])).toEqual(["old", "mixed"]);
    // Removed by an earlier version, which kept the title of the whole for each of them.
    expect(heldNames([at(`${T}\\old`, "Temporary files"), at(`${T}\\mixed`, "Temporary files")])).toEqual(["old", "mixed"]);
  });

  it("say so when they come back under another name", () => {
    expect(renamedText()).toBe("");
    expect(renamedText([])).toBe("");
    const one: [string, string] = ["C:\\a\\old.log", "C:\\a\\old (restored).log"];
    expect(renamedText([one])).toBe(' "old.log" is now called "old (restored).log", because there is a newer one with the old name.');
    expect(renamedText([one, one, one])).toContain("(and 2 more like it)");
  });
});

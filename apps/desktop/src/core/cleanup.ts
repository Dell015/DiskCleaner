// Removing, on the page side: which group a picked entry is in (shown on the review screen), the
// picks themselves, and taking removed entries out of the picture. The desktop app decides the
// group again in Rust (dc_api::cleanup) and checks the disk before anything moves; this copy only
// tells the person in advance.

import { FLAG, KIND, type Mark } from "./format";
import type { Tree } from "./tree";
import { human } from "./util";

export type Group = "safe" | "probably_safe" | "your_call" | "never";

export interface Eligibility {
  group: Group;
  /** Why it cannot be removed (never), or the finding's title. */
  why: string;
  /** The finding's reason id (suggested items). */
  reason?: string;
}

const NEVER_REASONS = new Set(["browser_profile_data", "wallet_or_vault"]);
// Same lists as dc_protected::not_your_own.
const SYSTEM_TOP = new Set(["windows", "windows.old", "program files", "program files (x86)", "programdata", "system volume information", "recovery", "boot", "efi", "perflogs", "config.msi", "msocache", "documents and settings", "intel", "amd", "nvidia", "drivers"]);
const NOT_A_PERSON = new Set(["default", "default user", "all users", "defaultapppool"]);
/** Folders of a profile that the protected list keeps (the removal engine refuses everything in them). */
const PROTECTED_USER = new Map([["documents", "your documents"], ["desktop", "your desktop"], ["pictures", "your pictures"], ["music", "your music"], ["videos", "your videos"]]);

/** Synced folders by their usual names (F06), each in the user's folder and at the top of a drive. */
const SYNCED: Record<string, string[]> = {
  "Dropbox": ["dropbox", "dropbox (*)", "* dropbox"],
  "Google Drive": ["my drive", "my drive (*)", "google drive", "google drive (*)", "mi unidad*", "mon drive*", "meine ablage*", "meu drive*", "il mio drive*", "mijn drive*", "マイドライブ*", "내 드라이브*", "我的云端硬盘*", "我的雲端硬碟*"],
  "iCloud": ["icloud*drive", "icloud*photos"],
  "Box": ["box sync"],
  "MEGA": ["mega", "megasync"],
  "pCloud": ["pcloud*drive", "pcloud*sync"],
  "Nextcloud": ["nextcloud"],
  "ownCloud": ["owncloud"],
  "Proton Drive": ["proton drive"],
  "Synology Drive": ["synologydrive"],
  "Yandex Disk": ["yandexdisk", "yandex.disk"],
  "Creative Cloud": ["creative cloud files*"],
  "Resilio Sync": ["resilio sync"],
};
const HOME = "*:\\users\\*\\";
const DRIVE = "*:\\";
const syncedWhy = (app: string): string => `your ${app} folder (removing something here also deletes it on all your devices)`;
const VIRTUAL_DISK = "virtual disk (holds a whole machine, WSL distro or Docker data)";
const VIRTUAL_COMPUTER = "virtual disk (removing it removes that whole computer and its files)";

/**
 * What looks like the person's own but must stay, and why: a copy of those rows of the protected
 * list (dc-protected/src/list.rs). A pattern with a drive means that place and everything in it;
 * one without means that name anywhere. tests/unit/refused.test.ts compares it with the Rust file.
 */
export const KEPT_LIST: readonly (readonly [pattern: string, why: string])[] = [
  ...Object.entries(SYNCED).flatMap(([app, names]) => names.flatMap((n) => [[HOME + n, syncedWhy(app)], [DRIVE + n, syncedWhy(app)]] as const)),
  [`${DRIVE}onedrive*`, syncedWhy("OneDrive")],
  [`${DRIVE}shared drives`, syncedWhy("Google Drive")],
  // Names many people also use for other things: only where the app puts them.
  [`${HOME}box`, syncedWhy("Box")],
  [`${HOME}sync`, syncedWhy("Sync (Sync.com, Syncthing)")],
  [`${HOME}appdata\\local\\google\\drivefs`, "Google Drive's own copy (it can hold files that are not uploaded yet)"],
  [`${HOME}appdata\\local\\pcloud`, "pCloud's own copy (it can hold files that are not uploaded yet)"],
  ["*.vhd", VIRTUAL_DISK],
  ["*.vhdx", VIRTUAL_DISK],
  ["*.avhd", VIRTUAL_COMPUTER],
  ["*.avhdx", VIRTUAL_COMPUTER],
  ["*.vmdk", VIRTUAL_COMPUTER],
  ["*.vdi", VIRTUAL_COMPUTER],
  ["*.qcow2", VIRTUAL_COMPUTER],
  ["*.pst", "Outlook's mailbox (removing it removes your email)"],
  ["*.ost", "Outlook's copy of your mailbox (removing it removes email that is only on this PC)"],
  ["*.kdbx", "your password safe (removing it removes your saved passwords)"],
  ["*.kdb", "your password safe (removing it removes your saved passwords)"],
  ["*.psafe3", "your password safe (removing it removes your saved passwords)"],
  [".git", "git repository (history may exist nowhere else)"],
  // Big files Windows keeps at the top of a drive.
  [`${DRIVE}pagefile.sys`, "paging file"],
  [`${DRIVE}hiberfil.sys`, "hibernation file"],
  [`${DRIVE}swapfile.sys`, "swap file"],
  [`${DRIVE}bootmgr`, "boot manager"],
  [`${DRIVE}bootnxt`, "boot manager"],
  ["system volume information", "restore points and volume metadata"],
  ["$recycle.bin", "Recycle Bin"],
];
/** Folder names games use for saved progress (F07; dc-protected/src/own.rs). */
const SAVES = new Set(["saved games", "savegames", "save games", "savegame", "saves"]);
const SAVES_WHY = "it holds saved games: removing it removes your progress in them";

/** A name with `*` (any text) in it, as the inside of a regular expression. */
const glob = (name: string): string => name.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
const KEPT_RULES = KEPT_LIST.map(([pattern, why]) => {
  const anywhere = !pattern.startsWith("*:");
  const parts = (anywhere ? [pattern] : pattern.split("\\").slice(1)).map((p) => new RegExp(`^${glob(p)}$`));
  return { anywhere, parts, why };
});
/** Quick look at one name: could a rule above, or a folder of saves, end in it? */
const KEPT_NAME = new RegExp(`^(${[...new Set([...KEPT_LIST.map(([p]) => glob(p.split("\\").pop() as string)), ...SAVES])].join("|")})[. ]*$`, "i");

/** Why the protected list keeps this path (its parts, lower case), or null. */
function keptByList(parts: string[]): string | null {
  for (const r of KEPT_RULES) {
    if (r.anywhere ? parts.some((p) => r.parts[0].test(p)) : parts.length >= r.parts.length && r.parts.every((p, k) => p.test(parts[k]))) return r.why;
  }
  return null;
}

/** The parts of a drive path below the drive, lower case (null if it is not one). */
function driveParts(path: string): string[] | null {
  const p = path.replace(/\//g, "\\").replace(/^\\\\\?\\/, "");
  if (!/^[a-z]:(\\|$)/i.test(p)) return null;
  return p.slice(2).split("\\").filter(Boolean).map((s) => s.toLowerCase().replace(/[. ]+$/, ""));
}

/** What a folder has inside that keeps it from being picked whole: the first of each kind. */
interface Holds {
  /** Entries looked at so far (they only ever get added). */
  done: number;
  /** `tree.reflagged` when they were looked at. */
  reflagged: number;
  list: Map<number, number>;
  saves: Map<number, number>;
  /** Files with more than one name. */
  links: Map<number, number>;
}
const HOLDS = new WeakMap<Tree, Holds>();

/** Looks at every name once per scan, not once per question (a scan can have millions). */
function holds(tree: Tree): Holds {
  let h = HOLDS.get(tree);
  if (h?.reflagged !== tree.reflagged) HOLDS.set(tree, h = { done: 1, reflagged: tree.reflagged, list: new Map(), saves: new Map(), links: new Map() });
  const note = (into: Map<number, number>, i: number): void => {
    for (let a = tree.parent[i]; a > 0 && !into.has(a); a = tree.parent[a]) into.set(a, i);
  };
  for (; h.done < tree.n; h.done++) {
    const i = h.done;
    if (tree.flags[i] & FLAG.hardlink) note(h.links, i);
    if (!KEPT_NAME.test(tree.names[i])) continue;
    const parts = driveParts(tree.path(i)) ?? [];
    if (keptByList(parts)) note(h.list, i);
    if (SAVES.has(parts[parts.length - 1])) note(h.saves, i);
  }
  return h;
}

/** Why `path` is not one of the person's own places (same rule as dc_protected::not_your_own), or null. */
export function notYourOwn(path: string): string | null {
  const parts = driveParts(path);
  if (!parts) return "its path cannot be understood";
  if (parts.length === 0) return "it is a whole drive";
  const first = parts[0];
  if (SYSTEM_TOP.has(first) || first.startsWith("$")) return "it is in a Windows or program folder";
  if (first === "users") {
    if (parts.length === 1) return "it holds every user profile";
    if (parts.length === 2) return "it is a whole user profile";
    if (NOT_A_PERSON.has(parts[1])) return "it is in a profile Windows keeps for itself";
    const folder = parts[2];
    if (folder.startsWith(".") || folder === "appdata" || folder.startsWith("ntuser")) return "it holds settings of apps and Windows for this user";
    if (folder.startsWith("onedrive")) return "it is in OneDrive: removing it here would also delete it from OneDrive";
  }
  if (parts.includes("appdata")) return "it holds settings of apps";
  if (parts.some((p) => p.startsWith("onedrive"))) return "it is in OneDrive: removing it here would also delete it from OneDrive";
  return keptByList(parts) ?? (parts.some((p) => SAVES.has(p)) ? SAVES_WHY : null);
}

/**
 * The age limit, in days, for removing `i` (0: none, all of it is meant): the strictest of the
 * findings on it and on the folders above, as in Rust (`Inspector::min_age_days`).
 */
function ageLimit(tree: Tree, i: number): number {
  let days = 0;
  for (let p = i; p >= 0; p = tree.parent[p]) {
    const mk = tree.markHere[p];
    if (mk >= 0) days = Math.max(days, tree.marks[mk].min_age_days ?? 0);
  }
  return days;
}

/** Entries whose own finding says they stay (Don't touch, or not offered), and the folders above them. */
const STAYS = new WeakMap<Mark[], { n: number; nodes: Set<number>; above: Set<number> }>();
function stays(tree: Tree): { nodes: Set<number>; above: Set<number> } {
  let s = STAYS.get(tree.marks);
  if (s?.n === tree.n) return s;
  s = { n: tree.n, nodes: new Set(), above: new Set() };
  for (const m of tree.marks) {
    if (m.node >= tree.n || (m.risk !== "dont_touch" && m.offered)) continue;
    s.nodes.add(m.node);
    for (let a = tree.parent[m.node]; a >= 0 && !s.above.has(a); a = tree.parent[a]) s.above.add(a);
  }
  STAYS.set(tree.marks, s);
  return s;
}

/**
 * What goes when `i` is removed: the outermost entries, and their bytes. Usually `i` itself, but
 * the removal engine leaves two things where they are, and so does this (the rest goes around them):
 * - the newer files, for an "older than N days" finding (D157); a file whose time is unknown
 *   counts as new;
 * - anything inside whose own finding says it stays, however old it is; a folder stands for
 *   everything in it (D158, `Inspector::kept_inside` in Rust).
 */
export function going(tree: Tree, i: number): { nodes: number[]; bytes: number } {
  const days = ageLimit(tree, i);
  const kept = stays(tree);
  if (!days && !kept.above.has(i)) return { nodes: [i], bytes: tree.agg[i] };
  const limit = days ? (tree.asOf || Date.now() / 1000) - days * 86_400 : Infinity;
  let bytes = 0;
  const walk = (at: number): { nodes: number[]; all: boolean } => {
    if (at !== i && kept.nodes.has(at)) return { nodes: [], all: false };
    if (tree.kind[at] !== KIND.dir) {
      // Unpacked or copied files keep an old date: they are as old as they have been here (D165).
      const goes = !days || (tree.kind[at] === KIND.file && tree.mtime[at] > 0 && Math.max(tree.mtime[at], tree.putHere.get(at) ?? 0) <= limit);
      if (goes) bytes += tree.agg[at];
      return { nodes: goes ? [at] : [], all: goes };
    }
    const nodes: number[] = [];
    let all = true;
    for (let c = tree.firstChild[at]; c >= 0; c = tree.nextSibling[c]) {
      const inside = walk(c);
      for (const n of inside.nodes) nodes.push(n);
      all &&= inside.all;
    }
    return { nodes: all && nodes.length ? [at] : nodes, all };
  };
  return { nodes: walk(i).nodes, bytes };
}

/** The group of an entry (same rules as dc_api::cleanup::eligibility; the age limit is checked by
 * the removal engine). */
export function eligibility(tree: Tree, i: number): Eligibility {
  const never = (why: string): Eligibility => ({ group: "never", why });
  if (i <= 0 || i >= tree.n) return never("it is not in the scan");
  if (tree.flags[i] & (FLAG.link | FLAG.cloud)) return never("it is a link or a cloud-only file");
  const inside = holds(tree);
  if (tree.flags[i] & FLAG.hardlink || inside.links.has(i)) return never("it is or holds a file with more than one name (a hard link); removing one name frees no space");
  // Its chain from the scanned root down.
  const chain: number[] = [];
  for (let a = i; a > 0; a = tree.parent[a]) chain.push(a);
  chain.reverse();
  if (chain.length <= 1) return never("it is the whole scanned drive or folder");
  const parts = driveParts(tree.path(i)) ?? [];
  // The Windows folder is on the protected list, whatever a finding says: Windows cleans it itself.
  if (parts[0] === "windows") return never("Rhizome protects it: the Windows folder");
  if (parts[0] === "users" && parts.length >= 3 && PROTECTED_USER.has(parts[2])) return never(`Rhizome protects it: ${PROTECTED_USER.get(parts[2])}`);
  // The protected list wins over every finding, and a folder cannot go with something of it inside.
  const listed = keptByList(parts);
  if (listed) return never(`Rhizome protects it: ${listed}`);
  const held = inside.list.get(i);
  if (held !== undefined) {
    const path = tree.path(held);
    return never(`something inside it is protected (${path}): Rhizome protects it: ${keptByList(driveParts(path) ?? [])}; remove smaller parts instead`);
  }
  // Saved games never go, not even where a rule finds them (a Temp folder, a cache) (D163).
  if (parts.some((p) => SAVES.has(p))) return never(SAVES_WHY);
  const saves = inside.saves.get(i);
  const savesInside = saves === undefined ? null : `something inside it must stay (${tree.path(saves)}): ${SAVES_WHY}; remove smaller parts instead`;
  const mk = tree.mark[i];
  if (mk >= 0) {
    const m = tree.marks[mk];
    if (m.source === "refused") return never(`Rhizome refuses it: ${m.detail}`);
    if (NEVER_REASONS.has(m.reason)) return never("it holds browser logins or keys; losing it can lose them for good");
    if (m.offered) {
      const days = ageLimit(tree, i);
      // Around old files they stay (they are marked); a whole folder would take them along.
      if (!days && savesInside) return never(savesInside);
      if (days && !going(tree, i).nodes.length) return never(tree.kind[i] === KIND.dir ? `nothing in it is older than ${days} days` : `it ${tree.putHere.has(i) ? `was put here less than ${days} days ago` : `is not older than ${days} days`}; only older files are removed here`);
      if (m.risk === "safe") return { group: "safe", why: m.title, reason: m.reason };
      if (m.risk === "probably_safe") return { group: "probably_safe", why: m.title, reason: m.reason };
      return never("Rhizome says to leave it");
    }
    if (m.risk === "dont_touch" && ageLimit(tree, i) > 0) return never(`Rhizome says to leave it: ${m.title}`);
  }
  const o = tree.owner[i];
  if (o >= 0) {
    const owner = tree.owners[o];
    if (owner.kind === "windows") return never("it belongs to Windows");
    const p = tree.path(i).toLowerCase();
    const f = owner.folder?.toLowerCase().replace(/\\+$/, "");
    if ((f && (p === f || p.startsWith(`${f}\\`))) || /^[a-z]:\\program files( \(x86\))?\\/.test(p)) return never(`it is part of the installed app "${owner.name}": remove the app with its own uninstaller`);
    return never(`it belongs to "${owner.name}" (app data); removing it can break or reset that app`);
  }
  // The person's own places, judged on the full path (scanning C:\\Program Files itself changes nothing).
  const why = notYourOwn(tree.path(i));
  if (why) return never(why);
  if (savesInside) return never(savesInside);
  return { group: "your_call", why: "" };
}

/** A pick: the entry, and the person's "I checked this" for a Probably safe one. */
export interface Pick { node: number; checked: boolean }

/** The title of the finding set on this very entry, or "" for something inside a finding: that goes
 * by its own name, or five folders in Temp would all be "Temporary files" (as in dc_api::cleanup). */
export function ownTitle(tree: Tree, i: number): string {
  const mk = tree.mark[i];
  return mk >= 0 && tree.marks[mk].node === i ? tree.marks[mk].title : "";
}

/** Drop picks that are inside other picks (the outer one moves them anyway). */
export function outermost(tree: Tree, nodes: number[]): number[] {
  const set = new Set(nodes);
  return nodes.filter((n) => {
    for (let a = tree.parent[n]; a > 0; a = tree.parent[a]) if (set.has(a)) return false;
    return true;
  });
}

/** Take an entry out of the picture (it was removed): sizes above it shrink, and it is unlinked. */
export function detach(tree: Tree, i: number): void {
  if (i <= 0 || i >= tree.n) return;
  const p = tree.parent[i];
  if (p < 0) return;
  // Already detached?
  let found = false;
  for (let c = tree.firstChild[p]; c >= 0; c = tree.nextSibling[c]) if (c === i) { found = true; break; }
  if (!found) return;
  const bytes = tree.agg[i];
  const files = tree.files[i];
  for (let a = p; a >= 0; a = tree.parent[a]) {
    tree.agg[a] -= bytes;
    tree.files[a] -= files;
  }
  if (tree.firstChild[p] === i) tree.firstChild[p] = tree.nextSibling[i];
  else {
    for (let c = tree.firstChild[p]; c >= 0; c = tree.nextSibling[c]) {
      if (tree.nextSibling[c] === i) {
        tree.nextSibling[c] = tree.nextSibling[i];
        if (tree.lastChild[p] === i) tree.lastChild[p] = c;
        break;
      }
    }
  }
  if (tree.lastChild[p] === i) tree.lastChild[p] = -1;
  tree.nextSibling[i] = -1;
  tree.childCount[p]--;
  tree.version++;
}

/**
 * How many days a removal is kept: the time the person was told when it was removed (`own`; none
 * for removals made by older versions), or the setting now when that is longer (as in Rust,
 * `Engine::expired`). So nothing is ever deleted sooner than was promised.
 */
export function keptDays(own: number | null | undefined, setting: number): number {
  return own && own > setting ? own : setting;
}

/** Days until a cleanup made at `created` is emptied. */
export function daysLeft(created: number, retentionDays: number, now = Date.now() / 1000): number {
  return Math.max(0, Math.ceil((created + retentionDays * 86_400 - now) / 86_400));
}

/** Put a detached entry back (Undo): it joins its folder again and the sizes above it grow. */
export function attach(tree: Tree, i: number): void {
  if (i <= 0 || i >= tree.n) return;
  const p = tree.parent[i];
  if (p < 0) return;
  for (let c = tree.firstChild[p]; c >= 0; c = tree.nextSibling[c]) if (c === i) return;
  tree.nextSibling[i] = tree.firstChild[p];
  tree.firstChild[p] = i;
  if (tree.lastChild[p] < 0) tree.lastChild[p] = i;
  tree.childCount[p]++;
  for (let a = p; a >= 0; a = tree.parent[a]) {
    tree.agg[a] += tree.agg[i];
    tree.files[a] += tree.files[i];
  }
  tree.version++;
}

/** What deleting a removal for good did, in words: `held` bytes were waiting, `freed` are gone. */
export function deletedText(held: number, freed: number): string {
  const text = `Deleted for good: ${human(freed)} freed.`;
  return freed < held ? `${text} ${human(held - freed)} could not be deleted (a program may be using it). It is still in the Removed tab, so you can try again later.` : text;
}

/** The app's folder in AppData or ProgramData that `path` is in ("Spotify"), or "". */
export function appFolder(path: string): string {
  const inside = /\\(?:appdata\\(?:local|roaming|locallow)|programdata)\\(.+)\\[^\\]+$/i.exec(path);
  return inside?.[1].split("\\").find((p) => !/^(temp|packages|microsoft|programs)$/i.test(p)) ?? "";
}

/** The name of a place. Many folders are just called "Cache", so the app is added when there is
 * one: "Cache (Spotify)". */
export function placeName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const app = appFolder(path);
  return app && !name.toLowerCase().includes(app.toLowerCase()) ? `${name} (${app})` : name;
}

/**
 * A clean-up item's title with whose it is, so rows are not all just "Cache". Not added when the
 * title says it already: "Chrome cache" needs no "(Google Chrome)".
 */
export function titleWithOwner(title: string, owner: string): string {
  const says = title.toLowerCase();
  const name = owner.toLowerCase();
  const known = !name || says.includes(name) || name.split(/[^\p{L}\d]+/u).some((w) => w.length > 3 && says.includes(w));
  return known ? title : `${title} (${owner})`;
}

/**
 * What removed items are called: the title they had in the list, so people find what they ticked
 * (the app is added when two share one). The person's own files keep their own names.
 */
export function heldNames(items: { original: string; title?: string; group?: string }[]): string[] {
  const titles = items.map((i) => (i.title && i.group?.includes("safe") ? i.title : ""));
  const names = items.map((i, k) => {
    const title = titles[k];
    if (!title) return placeName(i.original);
    return titleWithOwner(title, titles.indexOf(title) !== titles.lastIndexOf(title) ? appFolder(i.original) : "");
  });
  // Still the same name twice: the names of the places tell them apart.
  return names.map((n, k) => (names.indexOf(n) !== names.lastIndexOf(n) ? placeName(items[k].original) : n));
}

/** The names of the biggest removed items, and how many more there are (F04). */
export function biggestNames(items: { original: string; bytes: number; title?: string; group?: string }[], max = 5): { names: string[]; more: number } {
  const names = heldNames([...items].sort((a, b) => b.bytes - a.bytes).slice(0, max));
  return { names, more: items.length - names.length };
}

/** Longer than this since Rhizome was last open: ask before deleting old removals. */
const AWAY_SECS = 7 * 86_400;

/**
 * Ask before old removals are deleted at start-up, instead of doing it quietly? A wrong computer
 * clock makes them look old. So: yes when Rhizome was last open more than a week ago by this
 * clock, when the clock went backwards, and when it is not known (both in Unix seconds).
 */
export function askFirst(lastOpen: number | null, now: number): boolean {
  return !lastOpen || !(lastOpen > 0) || now < lastOpen || now - lastOpen > AWAY_SECS;
}

/** What to say when things came back under another name, because something newer has theirs. */
export function renamedText(renamed: [string, string][] = []): string {
  if (!renamed.length) return "";
  const name = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  const more = renamed.length > 1 ? ` (and ${renamed.length - 1} more like it)` : "";
  return ` "${name(renamed[0][0])}" is now called "${name(renamed[0][1])}"${more}, because there is a newer one with the old name.`;
}

/** Findings whose files are usually open, by reason id, so a skipped one is no surprise (F14). */
const IN_USE: Record<string, string> = {
  thumbnail_cache: "Windows is usually using this. If so, it is skipped, and that is fine.",
  temp_files: "Some of these are usually in use. Those are skipped, and that is fine.",
  shader_cache: "Some of these are usually in use. Those are skipped, and that is fine.",
  browser_cache: "In use while the browser is open. Close the browser first, or it may be skipped.",
};

/** "Usually in use" in plain words, or "" when nothing is known to keep it open. */
export function inUseNote(reason: string): string {
  return IN_USE[reason] ?? "";
}

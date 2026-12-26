// The graph view app: loads a view file, grows the graph like a scan, and wires the controls.
// Read-only: nothing here can delete, move or change a file.

import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/atkinson-hyperlegible-mono";
import { appendRange, emptyTree } from "./core/build";
import { KIND, type ViewData } from "./core/format";
import { DEFAULT_LOD, nodeKey, selectVisible, type Visible, type VisItem } from "./core/lod";
import { search } from "./core/search";
import type { Tree } from "./core/tree";
import { count, counted, getSizeUnits, human, SIZE_UNITS, setSizeUnits, type SizeUnits } from "./core/util";
import type { LoaderReply, LoaderRequest } from "./loader.worker";
import { LiveTree, simulateLive, type LiveEvent, type LiveSummary } from "./live";
import { appsInstalled, cleaningAvailable, driveSpace, folderSizes, pretendDeleted, pathsExist, type Removal, emptyCleanup, emptyExpired, expiredCleanups, listCleanups, missingHolding, pretendInUse, pretendSlow, removeItems, restoreItems, uninstallApp, usePretendCleaning, type CleanupInfo, type CleanupItem, type PickRequest } from "./platform";
import { askFirst, attach, biggestNames, daysLeft, deletedText, detach, eligibility, going, heldNames, inUseNote, keptDays, outermost, ownTitle, placeName, renamedText, titleWithOwner } from "./core/cleanup";
import type { PickHandlers } from "./panels/explorer";
import { aiStatus, appIcons, cancelDupes, cancelScan, confirmDrive, findDupes, isDesktop, isDriveRoot, latestReport, pickFolder, saveScan, setAiAccess, setAiScope, startScan, suggestedFolders } from "./platform";
import { applyDupEvent, emptyDups, pathFinder, simulateDups, type DupEvent, type DupState } from "./core/dupes";
import { makeDemo } from "./core/demo";
import { checkView } from "./core/format";
import { driveOf, HomeView, type DriveSpace } from "./panels/home";
import { GROUP_TEXT, yourFiles, type Group, type GroupId } from "./core/yours";
import { appCards, biggestPlace, whose, type AppCard } from "./core/apps";
import { about } from "./core/explain";
import { MoveWindow } from "./panels/move";
import { Viewer } from "./panels/viewer";
import { viewableSiblings } from "./core/view";
import { listMoves, movingAvailable, usePretendMoving, type MoveInfo } from "./platform";
import { appKind } from "./core/kinds";
import { FreeView } from "./panels/free";
import { ago } from "./core/inventory";
import { byId, clear, h } from "./panels/dom";
import { CATEGORY_LABELS, RISK_LABELS, renderApps, renderDetails, renderFindings, renderKey, type FindingFilter, type PanelActions } from "./panels/panels";
import { type ColorMode } from "./graph/encode";
import { GraphView, radiusFor } from "./graph/graph";
import { matchPreset, prefersReducedMotion, PRESET_NAMES, PRESETS, type Quality, type QualityId } from "./graph/quality";
import { paletteOf, STYLES, type StyleId } from "./graph/style";
import { ExplorerView } from "./panels/explorer";
import { OverviewView } from "./panels/overview";
import { AppsView } from "./panels/apps";
import { APP_KINDS, type AppKind } from "./core/kinds";
import { findPath } from "./core/uninstall";

/** A folder this big on screen (radius, px) opens when you zoom in; below CLOSE_PX it closes again. */
const OPEN_PX = 24;
const CLOSE_PX = 9;
/** How long the picture takes to build, per speed setting (slowest first). */
const REPLAY_SECONDS = [18, 11, 7, 4, 2];

type Tab = "findings" | "apps" | "unread" | "removed";

/** A live scan in progress (or just finished). */
interface LiveSession {
  id: number;
  lt: LiveTree | null;
  active: boolean;
  finished: boolean;
  summary: LiveSummary | null;
  queue: VisItem[];
  queued: Set<string>;
  partial: Visible;
  lastTarget: number;
  lastSync: number;
  last: number;
  credit: number;
  text: string;
  cancel: () => void;
  root: string;
  driveRoot: boolean;
  volumeUsed: number | null;
  files: number;
  dirs: number;
  current: string;
  phase: "reading" | "checking" | "placing";
  /** The user moved around the map during the scan: stop the paced reveal and show their view. */
  manual: boolean;
  lastList: number;
  /** When the scan started reading the disk (ms). */
  startedAt: number;
}
type Theme = "dark" | "light" | "system";

// ---------- settings (kept in this browser only) ----------

/** "overview" is everything at a glance (the default), "files" the simple list, "map" the node graph. */
type ViewMode = "home" | "free" | "overview" | "apps" | "files" | "map";
const VIEW_MODES: ViewMode[] = ["home", "free", "overview", "apps", "files", "map"];
/** Views without the side column (it opens when something is picked for details). */
const CALM_VIEWS: ViewMode[] = ["home", "free", "apps"];
/** The design the settings were last saved under (2: the calm redesign, D140). */
const LOOK_VERSION = 2;
interface Settings { style: StyleId; theme: Theme; quality: Quality; chosen: boolean; view: ViewMode; units: SizeUnits; lastUsed: boolean; keepReport: boolean; retention: number; /** Kinds the person chose for apps, by app name. */ appKinds: Record<string, AppKind>; /** Show every detail in the details panel (off: the simple facts only). */ details: boolean; lookVersion: number }
function loadSettings(): Settings {
  const base: Settings = { style: "calm", theme: "light", quality: { ...PRESETS.high }, chosen: false, view: "home", units: "windows", lastUsed: true, keepReport: true, retention: 30, appKinds: {}, details: false, lookVersion: LOOK_VERSION };
  if (prefersReducedMotion()) base.quality.motion = "reduced";
  try {
    const raw = JSON.parse(localStorage.getItem("dc-settings") ?? "null") as Partial<Settings> | null;
    if (raw && typeof raw === "object") {
      if (raw.style && raw.style in STYLES) base.style = raw.style;
      if (raw.theme === "dark" || raw.theme === "light" || raw.theme === "system") base.theme = raw.theme;
      if (raw.quality && typeof raw.quality === "object") base.quality = { ...base.quality, ...raw.quality };
      base.chosen = Boolean(raw.chosen);
      if (raw.view && VIEW_MODES.includes(raw.view)) base.view = raw.view;
      if (raw.units && SIZE_UNITS.includes(raw.units)) base.units = raw.units;
      if (typeof raw.lastUsed === "boolean") base.lastUsed = raw.lastUsed;
      if (typeof raw.keepReport === "boolean") base.keepReport = raw.keepReport;
      if (typeof raw.retention === "number" && [7, 14, 30, 60].includes(raw.retention)) base.retention = raw.retention;
      if (raw.appKinds && typeof raw.appKinds === "object") {
        for (const [name, k] of Object.entries(raw.appKinds)) if (typeof name === "string" && APP_KINDS.includes(k)) base.appKinds[name] = k;
      }
      if (typeof raw.details === "boolean") base.details = raw.details;
      // Settings from before the calm redesign: move to the new look and home once. The old
      // looks stay in Settings.
      if (raw.lookVersion !== LOOK_VERSION) {
        base.style = "calm";
        base.theme = "light";
        base.view = "home";
      }
    }
  } catch {
    /* storage may be unavailable; defaults are used */
  }
  const st = params.get("style");
  if (st && st in STYLES) base.style = st as StyleId;
  const th = params.get("theme");
  if (th === "dark" || th === "light" || th === "system") base.theme = th;
  const un = params.get("units") as SizeUnits | null;
  if (un && SIZE_UNITS.includes(un)) base.units = un;
  const vw = params.get("view");
  if (vw && VIEW_MODES.includes(vw as ViewMode)) base.view = vw as ViewMode;
  const q = params.get("quality");
  if (q && q in PRESETS) base.quality = { ...PRESETS[q as keyof typeof PRESETS] };
  return base;
}
const params = new URLSearchParams(location.search);
const settings = loadSettings();
setSizeUnits(settings.units);
function saveSettings(): void {
  try {
    localStorage.setItem("dc-settings", JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}
function isDark(): boolean {
  return settings.theme === "dark" || (settings.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

// ---------- state ----------

const state = {
  data: null as ViewData | null,
  tree: null as Tree | null,
  vis: null as Visible | null,
  replay: { running: false, paused: false, last: 0, shown: 0, order: [] as VisItem[], partial: null as Visible | null },
  live: null as LiveSession | null,
  opened: new Set<number>(),
  zoomOpened: new Set<number>(),
  closed: new Set<number>(),
  wide: new Set<number>(),
  selected: null as string | null,
  focusRoot: null as number | null,
  tab: "findings" as Tab,
  filter: "offered" as FindingFilter,
  findingsShown: 60,
  owner: -1,
  hitIndex: -1,
  /** What the last live scan could not read (empty for files and the demo). */
  unreadable: [] as { path: string; why: string }[],
  unreadableCount: 0,
  /** The folder the list shows (-1: the top of what was scanned). */
  folder: -1,
  /** A folder the user asked to see sorted in the Overview (-1: Downloads). */
  sortRoot: -1,
  /** The duplicate search for this scan. */
  dups: emptyDups() as DupState,
};

const app = byId("app");

// ---------- removing: picks (filled in further down) ----------

/** Picked entries, and the "I checked this" tick of Probably safe ones. */
const picks = new Map<number, boolean>();
/** Removing is available (a desktop build with it, or the browser stand-in). */
let cleaningOn = false;
/** Entries taken out of the picture per cleanup, so Undo can put them back. */
const removedNodes = new Map<string, number[]>();

function canPickNow(): boolean {
  if (!cleaningOn || !state.tree) return false;
  if (!isDesktop()) return !state.live?.active;
  // The desktop app removes from its last finished scan only.
  const s = state.live;
  return Boolean(s && s.finished && !s.active && s.summary?.status !== "cancelled");
}

/** Removing needs a recent scan (the desktop app refuses older ones too). */
const SCAN_FRESH_MINUTES = 60;

/** Minutes since the scan being removed from started (desktop), or 0. */
function scanAgeMinutes(): number {
  const s = state.live;
  if (!isDesktop() || !s) return 0;
  return Math.floor((Date.now() - s.startedAt) / 60_000);
}

const picking: PickHandlers = {
  enabled: () => canPickNow(),
  picked: (i) => picks.has(i),
  why: (i) => {
    const t = state.tree;
    if (!t) return "there is no scan";
    const e = eligibility(t, i);
    return e.group === "never" ? e.why : "";
  },
  toggle: (i) => {
    if (picks.has(i)) picks.delete(i);
    else picks.set(i, false);
    pickbar();
  },
};
let userMoved = false;
const view = new GraphView(byId("graph"), {
  select: (key) => select(key),
  toggle: (key) => toggle(key),
  hover: (key, x, y) => tip(key, x, y),
  cameraMoved: () => {
    zoomDetail();
    sizeKey();
    drawMinimap();
  },
  context: (key, x, y) => contextMenu(key, x, y),
});
view.setStyle(STYLES[settings.style], isDark());
view.setQuality(settings.quality);
const explorer = new ExplorerView(byId("explorer"), {
  select: (i) => select(i === null ? null : nodeKey(i)),
  open: (i) => goFolder(i),
  up: () => {
    const tree = state.tree;
    const f = curFolder();
    if (tree && f > 0) goFolder(tree.parent[f], f);
  },
  context: (i, x, y) => {
    const r = byId("stage").getBoundingClientRect();
    contextMenu(nodeKey(i), x - r.left, y - r.top);
  },
  sort: (f) => {
    state.sortRoot = f;
    setViewMode("overview");
  },
  pick: picking,
  notRead: () => state.unreadableCount,
  showNotRead: () => {
    app.classList.add("show-side");
    app.classList.remove("no-side");
    closeDrawer();
    setTab("unread");
  },
});
const overview = new OverviewView(byId("overview"), {
  open: (i) => {
    const tree = state.tree;
    if (!tree) return;
    if (tree.kind[i] === KIND.dir && tree.childCount[i] > 0) goFolder(i);
    else goFolder(tree.parent[i], i);
  },
  clearSort: () => {
    state.sortRoot = -1;
    renderFlat();
  },
  dups: () => state.dups,
  canFindDups: () => dupsAvailable(),
  findDups: (within) => startDups(within),
  cancelDups: () => stopDups(),
  pick: picking,
});
const appsView = new AppsView(byId("appsView"), {
  open: (i) => {
    const tree = state.tree;
    if (!tree) return;
    if (tree.kind[i] === KIND.dir && tree.childCount[i] > 0) goFolder(i);
    else goFolder(tree.parent[i], i);
  },
  showOnMap: (o) => {
    setViewMode("map");
    actions.focusOwner(o);
    setTab("apps");
  },
  appIcon: (o) => appIconFor(o),
  pick: picking,
  canUninstall: () => cleaningOn,
  uninstall: (name, publisher) => uninstallApp(name, publisher),
  stillInstalled: (names) => appsInstalled(names),
  stillThere: (paths) => pathsExist(paths),
  folderSizes: (paths) => folderSizes(paths),
  removeLeftBehind: (app, paths) => removeLeftBehind(app, paths),
  canMove: () => movingOn,
  moveApp: (owner) => openMove(owner),
  moveNote: (name) => moveNote(name),
  preview: (nodes, at) => {
    if (state.tree) viewer.open(state.tree, nodes, at);
  },
  kinds: () => settings.appKinds,
  setKind: (name, kind) => {
    if (kind) settings.appKinds[name] = kind;
    else delete settings.appKinds[name];
    saveSettings();
  },
});
/** An app's icon, or its first letter on a quiet tile. */
function appIconEl(owner: number, name: string): HTMLElement {
  const url = appIconFor(owner);
  if (url) return h("img", { class: "ap-icon", attrs: { src: url, alt: "", width: "24", height: "24", draggable: "false" } });
  return h("span", { class: "ap-icon letter", attrs: { "aria-hidden": "true" } }, (name.trim()[0] ?? "?").toUpperCase());
}

/** Open the Library at an app, a group of files, or one of its sections. */
function openLibrary(how: { owner?: number; group?: GroupId; section?: "all" | "files"; backTo?: { label: string; go: () => void } }): void {
  if (how.owner !== undefined) appsView.openApp(how.owner, how.backTo);
  else if (how.group !== undefined) appsView.openGroup(how.group, how.backTo);
  else appsView.setSection(how.section ?? "all");
  if (settings.view === "apps") renderAppsView(true);
  else setViewMode("apps");
}

/** Removed items still waiting, as last read (null: removing is not available here); `byDrive`:
 * their bytes per drive root (C:\\), which still take space there (D156). */
let removedNow: { count: number; bytes: number; byDrive: Record<string, number> } | null = null;
let removedAsked = false;
function noteRemoved(list: CleanupInfo[]): void {
  const held = list.flatMap((c) => c.items.filter((i) => i.state === "held"));
  const byDrive: Record<string, number> = {};
  for (const i of held) {
    const d = /^([a-z]):/i.exec(i.original)?.[1]?.toUpperCase();
    if (d) byDrive[`${d}:\\`] = (byDrive[`${d}:\\`] ?? 0) + i.bytes;
  }
  const next = { count: held.length, bytes: held.reduce((a, i) => a + i.bytes, 0), byDrive };
  const changed = !removedNow || removedNow.count !== next.count || removedNow.bytes !== next.bytes;
  removedNow = next;
  // The start screen has no other way to them.
  byId("emptyRemoved").hidden = !next.count;
  byId("emptyRemovedText").textContent = `${human(next.bytes)} you removed can still be put back.`;
  if (changed && settings.view === "home") renderHome(true);
}

/** What had the focus before the side panel was asked for: closing the panel gives it back. */
let sideFrom: HTMLElement | null = null;

/** Open the side panel at a list (the calm views hide it until asked), with the focus in it. */
function openSide(tab: Tab): void {
  const from = document.activeElement;
  if (!app.classList.contains("show-side")) sideFrom = from instanceof HTMLElement && from !== document.body ? from : null;
  app.classList.add("show-side");
  app.classList.remove("no-side");
  closeDrawer();
  setTab(tab);
  document.querySelector<HTMLElement>(`#side .tabs [data-tab="${tab}"]`)?.focus({ preventScroll: true });
}

/** The side panel was asked for, so it can be closed again (elsewhere it is part of the page). */
function sideCloses(): boolean {
  return byId("sideClose").offsetParent !== null && !app.classList.contains("drawer-on");
}

function closeSide(): void {
  stopHold?.();
  app.classList.remove("show-side");
  const back = sideFrom?.isConnected && sideFrom.offsetParent ? sideFrom : document.querySelector<HTMLElement>("#viewSeg button.on");
  sideFrom = null;
  back?.focus({ preventScroll: true });
}

/** Open the side panel at the Removed tab. */
function openRemovedTab(): void {
  openSide("removed");
}

/** Something was removed, put back or deleted for good: read the drive and the Removed list again. */
function spaceChanged(): void {
  askDrive(true);
  if (cleaningOn) void listCleanups().then(noteRemoved).catch(() => undefined);
}

// ---------- The drive's size and free space, as Windows counts them now (F02, D155) ----------

/** The scanned drive's size and free space, as last read (null: not known here). */
let driveNow: DriveSpace | null = null;
let driveAsked = { root: "", at: 0 };
/** The browser demo is shown (it gets a stand-in drive, so its Home looks like the app's). */
let demoShown = false;
/** Browser demo: a 1 TB drive with 14 GB the scan "could not read"; what was in use at the start. */
const DEMO_DRIVE = 1_000_202_273_280;
const DEMO_UNSEEN = 14e9;
const demoUsed = new WeakMap<Tree, number>();

/**
 * Read the scanned drive's free space again (at most every 5 s, or at once with `now`), then
 * redraw Home if it changed. A scan of folders on two drives, or of a network folder, has none.
 */
function askDrive(now = false): void {
  const t = state.tree;
  if (!t || t.n === 0) return;
  const roots: string[] = [];
  for (let c = t.firstChild[0]; c >= 0; c = t.nextSibling[c]) roots.push(t.names[c]);
  const root = driveOf(roots);
  const took = (d: { total: number; free: number } | null): void => {
    const next = d && root ? { root, total: d.total, free: d.free } : null;
    const changed = next?.total !== driveNow?.total || next?.free !== driveNow?.free || next?.root !== driveNow?.root;
    driveNow = next;
    if (changed && settings.view === "home") renderHome(true);
  };
  if (!root) return took(null);
  if (!isDesktop()) {
    if (!demoShown && !state.live) return took(null);
    if (state.live?.active) return; // the stand-in is sized from the finished scan
    // In use on the stand-in drive: what the demo scan counted at first (removing keeps it there).
    if (!demoUsed.has(t)) demoUsed.set(t, t.agg[0] + DEMO_UNSEEN);
    return took({ total: DEMO_DRIVE, free: DEMO_DRIVE - (demoUsed.get(t) ?? 0) + pretendDeleted() });
  }
  const at = Date.now();
  if (!now && driveAsked.root === root && at - driveAsked.at < 5000) return;
  driveAsked = { root, at };
  void driveSpace(root).then(took, () => took(null));
}

// ---------- Moving apps to another drive (B11, D141) ----------
let movingOn = false;
let movesNow: MoveInfo[] = [];
const mover = new MoveWindow(() => void refreshMoves());

/** Read the moves again and redraw what shows them. */
async function refreshMoves(): Promise<void> {
  if (!movingOn) return;
  try {
    movesNow = await listMoves();
  } catch {
    movesNow = [];
  }
  if (settings.view === "home") renderHome(true);
  if (settings.view === "apps") renderAppsView(true);
}

/** Open the move window for an app of the scan. */
function openMove(owner: number): void {
  const tree = state.tree;
  if (!tree) return;
  const o = tree.owners[owner];
  const place = biggestPlace(tree, owner);
  const folder = o.folder ?? (place >= 0 ? tree.path(place) : "");
  if (!folder) {
    toast(`Windows has no folder recorded for ${o.name}.`);
    return;
  }
  void mover.open({ name: o.name, publisher: o.publisher, folder, game: appKind(tree, owner, settings.appKinds) === "game" });
}

/** On an app's page: its latest move, if it needs or allows something. */
function moveNote(name: string): HTMLElement | null {
  const m = movesNow.find((x) => x.app === name && x.state !== "failed" && x.state !== "moved_back");
  if (!m) return null;
  const acts: HTMLElement[] = [];
  if (m.state === "waiting") acts.push(h("button", { class: "primary", onclick: () => mover.waiting(m) }, "Check it now"));
  if (m.state === "done") acts.push(h("button", { onclick: () => void mover.back(m) }, "Move it back"));
  if (m.state === "moving" || m.state === "moving_back") acts.push(h("button", { class: "primary", onclick: () => void mover.list() }, "Finish safely"));
  const text = m.state === "waiting" ? `Moved to ${m.dest}. Open it and check it works, then press It works.` : m.state === "done" ? `Moved to ${m.dest}.` : "Rhizome stopped while moving it. Finish it safely before anything else.";
  return h("div", { class: `ap-movenote s-${m.state}` }, h("span", {}, text), ...acts);
}

async function setupMoving(): Promise<void> {
  if (!isDesktop() && params.has("moving")) {
    usePretendMoving((name) => {
      const t = state.tree;
      const o = t?.owners.find((x) => x.name === name);
      return o?.launcher?.toLowerCase().replace(/[^a-z]/g, "") || undefined;
    });
  }
  try {
    movingOn = await movingAvailable();
  } catch {
    movingOn = false;
  }
  if (!movingOn) return;
  await refreshMoves();
  renderFlat();
}

const home = new HomeView(byId("home"), {
  kinds: () => settings.appKinds,
  freeUp: (step) => {
    free.go(step);
    if (settings.view === "free") renderFree(true);
    else setViewMode("free");
  },
  biggest: () => {
    state.folder = listRoot();
    state.selected = null;
    if (settings.view !== "files") setViewMode("files");
    goFolder(listRoot());
  },
  apps: () => openLibrary({ section: "all" }),
  files: () => openLibrary({ section: "files" }),
  openApp: (owner) => openLibrary({ owner, backTo: { label: "Home", go: () => setViewMode("home") } }),
  openGroup: (group) => openLibrary({ group, backTo: { label: "Home", go: () => setViewMode("home") } }),
  appIcon: appIconEl,
  removed: () => removedNow,
  drive: () => driveNow,
  showRemoved: () => openRemovedTab(),
  deletedNow: () => deletedNow,
  overview: () => setViewMode("overview"),
  retention: () => settings.retention,
  moves: () => (movingOn ? movesNow : []),
  checkMove: (m) => (m.state === "waiting" ? mover.waiting(m) : void mover.list()),
  openMoves: () => void mover.list(),
});
const free = new FreeView(byId("free"), {
  kinds: () => settings.appKinds,
  pick: picking,
  setPicked: (nodes, on) => {
    for (const i of nodes) {
      if (on && picking.why(i) === "") picks.set(i, false);
      else if (!on) picks.delete(i);
    }
    pickbar();
  },
  review: () => openReview(),
  picked: () => {
    const t = state.tree;
    const nodes = pickedNodes();
    return { count: nodes.length, bytes: t ? nodes.reduce((a, i) => a + going(t, i).bytes, 0) : 0 };
  },
  openApp: (owner) => openLibrary({ owner, backTo: { label: "Free up space", go: () => setViewMode("free") } }),
  appIcon: appIconEl,
  home: () => setViewMode("home"),
  retention: () => settings.retention,
  canMove: () => movingOn,
  moveApp: (owner) => openMove(owner),
});
(window as unknown as { __dc: unknown }).__dc = { state, view, settings, refresh: () => refresh(false), reveal: (n: number) => reveal(n), scanFolder: (p?: string) => scanFolder(p), setViewMode: (m: ViewMode) => setViewMode(m), goFolder: (i: number) => goFolder(i), curFolder: () => curFolder(), findDups: (w: number) => startDups(w), askExpired: () => emptyOld(), pretendInUse, pretendSlow };
// Development builds only: the smoke test calls the real removal path without clicking.
if (import.meta.env.DEV) (window as unknown as { __dcRemove: unknown }).__dcRemove = (paths: string[]) => removeItems(paths.map((path) => ({ path, checked: true, understood: true })), () => undefined, settings.retention);

// ---------- loading ----------

let worker: Worker | null = null;
function load(req: LoaderRequest): void {
  demoShown = req.type === "demo";
  worker?.terminate();
  worker = new Worker(new URL("./loader.worker.ts", import.meta.url), { type: "module" });
  byId("loading").hidden = false;
  byId("loadingText").textContent = "Loading";
  hideError();
  worker.onmessage = (e: MessageEvent<LoaderReply>) => {
    const m = e.data;
    if (m.type === "progress") byId("loadingText").textContent = m.step;
    else if (m.type === "error") {
      byId("loading").hidden = true;
      showError(m.message);
      worker?.terminate();
      worker = null;
    } else {
      byId("loading").hidden = true;
      worker?.terminate();
      worker = null;
      start(m.data);
    }
  };
  worker.onerror = () => {
    byId("loading").hidden = true;
    showError("The file could not be loaded.");
  };
  worker.postMessage(req);
}

function start(data: ViewData): void {
  endLive();
  state.data = data;
  state.tree = emptyTree(data);
  state.vis = null;
  state.opened.clear();
  state.zoomOpened.clear();
  state.closed.clear();
  state.wide.clear();
  state.selected = null;
  state.focusRoot = null;
  state.owner = -1;
  state.folder = -1;
  state.sortRoot = -1;
  resetScanExtras();
  state.findingsShown = 60;
  state.filter = data.marks.some((m) => m.offered) ? "offered" : data.marks.length ? "shown" : "offered";
  clearFocusTimers();
  closeDrawer();
  view.reset();
  view.setFocusOwner(-1);
  byId("empty").hidden = true;
  byId("minimap").hidden = false;
  userMoved = false;
  state.replay = { running: true, paused: false, last: 0, shown: 0, order: [], partial: null };
  frameTimes = [];
  prepare(data, 0);
}

/**
 * Step 1: put every entry in the tree, a slice per frame so the page stays responsive.
 * The data is already scanned; nothing here is shown yet.
 */
function prepare(data: ViewData, from: number): void {
  const tree = state.tree;
  if (!tree || state.data !== data) return;
  const n = data.names.length;
  const to = Math.min(n, from + 150_000);
  appendRange(tree, data, from, to);
  if (to < n) {
    byId("loading").hidden = false;
    byId("loadingText").textContent = `Preparing: ${Math.round((to / n) * 100)}%`;
    requestAnimationFrame(() => prepare(data, to));
    return;
  }
  byId("loading").hidden = true;
  renderSide();
  // Step 2: decide the final picture once, then reveal it at a steady pace.
  const root = pictureRoot();
  view.rootNode = root;
  const target = selectVisible(tree, { ...DEFAULT_LOD, budget: settings.quality.budget }, { opened: new Set(), closed: new Set(), wide: new Set(), mustShow: new Set(), root });
  const depthOf = (it: VisItem): number => (it.node >= 0 ? tree.depth[it.node] : tree.depth[it.group?.parent ?? 0] + 1);
  const rank = new Map(target.items.map((it, i) => [it.key, i]));
  // Outward in rings from the root (folders first in each ring, biggest first): the graph reaches out.
  state.replay.order = target.items.slice().sort((a, b) => depthOf(a) - depthOf(b) || (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0));
  state.replay.partial = { items: [], byKey: new Map(), open: new Set(), truncated: false };
  // The list has nothing to animate; the map grows ring by ring.
  if (settings.quality.motion !== "full" || settings.view !== "map") {
    finishReplay();
    return;
  }
  byId("scan").hidden = false;
  byId("pause").textContent = "Pause";
  key();
  state.replay.last = performance.now();
  requestAnimationFrame(revealStep);
}

function replay(): void {
  if (state.data) {
    const d = state.data;
    const motion = settings.quality.motion;
    settings.quality.motion = "full";
    start(d);
    settings.quality.motion = motion;
  }
}

/** Frame times seen while the picture grew: they decide whether graphics should step down. */
let frameTimes: number[] = [];

/** Step 3: a few more nodes every frame, at the same rate whatever the size of the disk. */
function revealStep(now: number): void {
  try {
    revealFrame(now);
  } catch (err) {
    // Never leave the picture half built: show the rest at once.
    console.error("building the picture failed; showing it all at once", err);
    finishReplay();
  }
}

function revealFrame(now: number): void {
  const r = state.replay;
  const tree = state.tree;
  const part = r.partial;
  if (!r.running || !tree || !part) return;
  const dt = Math.min(64, now - r.last);
  r.last = now;
  if (!r.paused) {
    frameTimes.push(dt);
    const secs = REPLAY_SECONDS[Number(byId<HTMLInputElement>("speed").value) - 1] ?? 7;
    const before = Math.floor(r.shown);
    // The whole build takes `secs`, but never slower than 60 nodes a second (small trees are quick).
    const rate = Math.max(r.order.length / secs, 60);
    r.shown = Math.min(r.order.length, r.shown + rate * (dt / 1000));
    const upto = Math.floor(r.shown);
    let head: string | null = null;
    for (let i = before; i < upto; i++) {
      const it = { ...r.order[i], open: false };
      part.items.push(it);
      part.byKey.set(it.key, it);
      if (it.parentKey) {
        const parent = part.byKey.get(it.parentKey);
        if (parent && parent.node >= 0 && !parent.open) {
          parent.open = true;
          part.open.add(parent.node);
        }
        head = it.parentKey;
      }
    }
    if (upto > before) {
      view.sync(tree, part, true);
      if (head) view.setHead(head);
      setScan("Building the picture", (upto / r.order.length) * 100, `${count(upto)} of ${count(r.order.length)} nodes`, `${count(tree.files[0])} files, ${human(tree.agg[0])}`);
      drawMinimap();
    }
  }
  if (r.shown >= r.order.length) {
    finishReplay();
    return;
  }
  requestAnimationFrame(revealStep);
}

function finishReplay(): void {
  const r = state.replay;
  const tree = state.tree;
  if (!tree || !r.running) return;
  r.running = false;
  r.shown = r.order.length;
  byId("scan").hidden = true;
  view.setHead(null);
  refresh(true);
  renderSide();
  // The Library's tick boxes appear only once the scan is finished: draw it again.
  renderAppsView(true);
  settle();
}

/** Once the layout is calm: frame everything (unless the user moved), then hold still. */
function settle(): void {
  const started = performance.now();
  const wait = (): void => {
    // Wait for the layout to calm down, but never more than 5 s.
    if (view.layoutRunning() && !userMoved && performance.now() - started < 5000) setTimeout(wait, 300);
    else {
      if (!userMoved) view.fit();
      view.freeze(true);
      view.stable = true;
      autoQuality();
    }
  };
  setTimeout(wait, 600);
}


// ---------- progress readout ----------

/** Update the progress readout. `pct` null means "how much is left is not known". */
function setScan(title: string, pct: number | null, meta: string, countText: string, path = ""): void {
  byId("scanTitle").textContent = title;
  byId("scanPct").textContent = pct === null ? "" : `${Math.floor(pct)}%`;
  const bar = byId("scanFill").parentElement as HTMLElement;
  bar.classList.toggle("unknown", pct === null);
  byId("scanFill").style.width = pct === null ? "" : `${Math.min(100, Math.max(0, pct))}%`;
  if (pct !== null) bar.setAttribute("aria-valuenow", String(Math.floor(pct)));
  else bar.removeAttribute("aria-valuenow");
  byId("scanText").textContent = meta;
  byId("scanCount").textContent = countText;
  byId("scanPath").textContent = path;
}

// ---------- live scan (desktop app, or a simulated one with ?live=demo) ----------

let liveCounter = 0;

/** Stop any live scan and forget it (a file or the demo is being opened instead). */
function endLive(): void {
  const s = state.live;
  if (!s) return;
  if (s.active) s.cancel();
  s.active = false;
  state.live = null;
  byId("stop").hidden = true;
}

/** Ask for a folder (or take one) and scan it live. */
async function scanFolder(path?: string): Promise<void> {
  try {
    const desktop = isDesktop();
    if (!desktop && !params.has("live")) return;
    const target = path ?? (desktop ? await pickFolder() : "C:\\");
    if (!target) return;
    let allow = false;
    if (desktop && (await isDriveRoot(target))) {
      if (!(await confirmDrive(target))) return;
      allow = true;
    }
    beginLive((on) => {
      if (desktop) {
        startScan(target, allow, { withUsage: settings.lastUsed, keepReport: settings.keepReport }, on).catch((e) => on({ type: "failed", message: String(e) }));
        return () => void cancelScan();
      }
      // Browser checks: pretend to scan the demo disk.
      const sim = simulateLive(checkView(makeDemo(Number(params.get("live")) || 150_000)), on);
      return () => sim.cancel();
    });
  } catch (e) {
    showError(`The scan could not start: ${String(e)}`);
  }
}

function beginLive(starter: (on: (e: LiveEvent) => void) => () => void): void {
  endLive();
  state.replay.running = false;
  worker?.terminate();
  state.data = null;
  state.tree = null;
  state.vis = null;
  state.opened.clear();
  state.zoomOpened.clear();
  state.closed.clear();
  state.wide.clear();
  state.selected = null;
  state.focusRoot = null;
  state.owner = -1;
  state.folder = -1;
  state.sortRoot = -1;
  resetScanExtras();
  clearFocusTimers();
  closeDrawer();
  view.reset();
  view.setFocusOwner(-1);
  userMoved = false;
  frameTimes = [];
  byId("empty").hidden = true;
  byId("minimap").hidden = false;
  byId("scan").hidden = false;
  byId("scan").classList.add("live");
  byId("stop").hidden = false;
  setScan("Starting the scan", null, "", "");
  const id = ++liveCounter;
  const session: LiveSession = {
    id, lt: null, active: true, finished: false, summary: null, queue: [], queued: new Set(),
    partial: { items: [], byKey: new Map(), open: new Set(), truncated: false },
    lastTarget: 0, lastSync: 0, last: performance.now(), credit: 0, text: "Starting", cancel: () => undefined,
    root: "", driveRoot: false, volumeUsed: null, files: 0, dirs: 0, current: "", phase: "reading", manual: false, lastList: -1e9, startedAt: Date.now(),
  };
  state.live = session;
  session.cancel = starter((e) => onLiveEvent(id, e));
}

function onLiveEvent(id: number, e: LiveEvent): void {
  const s = state.live;
  if (!s || s.id !== id) return;
  switch (e.type) {
    case "started":
      s.root = e.root;
      s.driveRoot = Boolean(e.drive_root);
      s.volumeUsed = e.drive_root && e.volume_used ? e.volume_used : null;
      s.lt = new LiveTree(e.root);
      state.tree = s.lt.tree;
      view.rootNode = 1;
      renderSide();
      key();
      crumbs();
      s.last = performance.now();
      requestAnimationFrame(liveStep);
      break;
    case "batch":
      s.lt?.add(e.dirs);
      break;
    case "progress":
      s.files = e.files;
      s.dirs = e.dirs;
      s.current = e.current;
      break;
    case "analysing":
      s.phase = "checking";
      break;
    case "finished": {
      s.summary = e;
      state.unreadable = e.unreadable ?? [];
      state.unreadableCount = e.errors;
      byId("unreadTab").hidden = e.errors === 0;
      byId("unreadTab").textContent = `Not read (${count(e.errors)})`;
      // A finished scan (not a stopped one) can be saved and opened again later.
      byId("saveBtn").hidden = !isDesktop() || e.status === "cancelled";
      s.lt?.finish(e);
      s.finished = true;
      s.phase = "placing";
      if (e.status === "cancelled") toast("Scan stopped. The picture shows what was read; no checks were run.");
      else if (e.status === "partial") toast(`Done. ${count(e.errors)} entries could not be read (usually folders Windows keeps private).`);
      else if (!e.apps_known) toast("Done. Installed apps could not be read, so owners and leftovers are missing.");
      else toast("Scan finished.");
      break;
    }
    case "failed":
      s.active = false;
      byId("scan").hidden = true;
      byId("stop").hidden = true;
      showError(e.message);
      break;
  }
}

/** Every frame: new nodes join at a steady pace; every 400 ms the picture's target is worked out again. */
function liveStep(now: number): void {
  const s = state.live;
  const tree = state.tree;
  if (!s || !s.active || !tree) return;
  try {
    // Slow frames still drain the queue at the intended pace (up to a quarter second per frame).
    const dt = Math.min(250, now - s.last);
    s.last = now;
    frameTimes.push(Math.min(64, dt));
    if (settings.view !== "map" || s.manual) {
      // No paced reveal: the list (or the user's own map) updates a few times a second; the
      // Overview, which adds up everything, every two seconds.
      const every = settings.view === "overview" ? 2000 : 450;
      if (now - s.lastList > every || s.finished) {
        s.lastList = now;
        liveReadout(s, tree);
        if (settings.view !== "map") renderFlat();
        else refresh(true);
      }
      if (s.finished) {
        finishLive();
        return;
      }
      requestAnimationFrame(liveStep);
      return;
    }
    if (now - s.lastTarget > 400 || (s.finished && s.queue.length === 0 && now - s.lastTarget > 100)) {
      s.lastTarget = now;
      liveTarget(s, tree);
    }
    const rate = Math.max(45, s.queue.length / 1.4);
    s.credit += (rate * dt) / 1000;
    let k = Math.floor(s.credit);
    s.credit -= k;
    const wanted = k;
    let added = 0;
    let head: string | null = null;
    const part = s.partial;
    const cap = DEFAULT_LOD.hardCap;
    let tries = s.queue.length;
    while (k > 0 && s.queue.length > 0 && part.items.length < cap && tries-- > 0) {
      const it = s.queue.shift()!;
      if (it.parentKey && !part.byKey.has(it.parentKey)) {
        s.queue.push(it); // its folder is not on screen yet
        continue;
      }
      s.queued.delete(it.key);
      const c = { ...it, open: false };
      part.items.push(c);
      part.byKey.set(c.key, c);
      if (c.parentKey) {
        const parent = part.byKey.get(c.parentKey);
        if (parent && parent.node >= 0 && !parent.open) {
          parent.open = true;
          part.open.add(parent.node);
        }
        head = c.parentKey;
      }
      k--;
      added++;
    }
    if (added > 0 || now - s.lastSync > 250) {
      s.lastSync = now;
      view.sync(tree, part, true);
      if (head) view.setHead(head);
      liveReadout(s, tree);
      drawMinimap();
      status();
    }
    // Done, or nothing left that can join (never wait forever on entries whose folder is not shown).
    if (s.finished && (s.queue.length === 0 || (wanted > 0 && added === 0) || part.items.length >= cap)) {
      finishLive();
      return;
    }
  } catch (err) {
    console.error("the live picture failed; showing the result directly", err);
    finishLive();
    return;
  }
  requestAnimationFrame(liveStep);
}

/** The readout while a live scan runs. */
function liveReadout(s: LiveSession, tree: Tree): void {
  const found = tree.agg[0];
  // Once reading is done there is nothing left to stop.
  byId("stop").hidden = s.phase !== "reading";
  const counts = `${count(Math.max(s.files, tree.files[0]))} files, ${count(Math.max(s.dirs, 0))} folders`;
  if (s.phase === "checking") {
    setScan("Checking what was found", null, "Cleanup rules, app owners and leftovers", counts);
  } else if (s.phase === "placing") {
    const total = s.partial.items.length + s.queue.length;
    setScan("Placing the last folders", total ? (s.partial.items.length / total) * 100 : 100, `${count(s.partial.items.length)} of ${count(total)} nodes`, counts);
  } else if (s.volumeUsed) {
    // A whole drive: compare what was found with the space in use (never shows 100% before the end).
    setScan(`Reading ${s.root}`, Math.min(99, (found / s.volumeUsed) * 100), `${human(found)} of ${human(s.volumeUsed)} in use`, counts, s.current);
  } else {
    setScan(`Reading ${s.root}`, null, `${human(found)} found`, counts, s.current);
  }
}

/** Work out what the picture should hold now and queue what is new (nothing shown is removed). */
function liveTarget(s: LiveSession, tree: Tree): void {
  if (tree.n < 2) return;
  const target = selectVisible(tree, { ...DEFAULT_LOD, budget: settings.quality.budget }, { opened: new Set(), closed: new Set(), wide: new Set(), mustShow: new Set(), root: 1 });
  const depthOf = (it: VisItem): number => (it.node >= 0 ? tree.depth[it.node] : tree.depth[it.group?.parent ?? 0] + 1);
  const rank = new Map(target.items.map((it, i) => [it.key, i]));
  const fresh = target.items.filter((it) => !s.partial.byKey.has(it.key) && !s.queued.has(it.key));
  fresh.sort((a, b) => depthOf(a) - depthOf(b) || (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0));
  for (const it of fresh) {
    s.queue.push(it);
    s.queued.add(it.key);
  }
  // "More items" nodes already on screen keep counting up.
  for (const it of target.items) {
    if (!it.group) continue;
    const shown = s.partial.byKey.get(it.key);
    if (shown) shown.group = it.group;
  }
}

function finishLive(): void {
  const s = state.live;
  if (!s) return;
  s.active = false;
  s.finished = true;
  byId("scan").hidden = true;
  byId("scan").classList.remove("live");
  byId("stop").hidden = true;
  view.setHead(null);
  refresh(true);
  renderSide();
  settle();
}

// ---------- visible set ----------

function pictureRoot(): number {
  const data = state.data;
  const tree = state.tree;
  if (state.focusRoot !== null && tree && state.focusRoot < tree.n) return state.focusRoot;
  if (state.live && tree && tree.n > 1) return 1;
  if (data && tree && data.roots.length === 1 && tree.n > 1) return 1;
  return 0;
}

function selectedNode(): number | null {
  const k = state.selected;
  return k && k.startsWith("n") ? Number(k.slice(1)) : null;
}

function refresh(animate: boolean): void {
  const tree = state.tree;
  if (!tree || tree.n === 0) return;
  if (settings.view !== "map") {
    renderFlat();
    crumbs();
    return;
  }
  // While a live scan grows the picture, its own loop owns the graph (until the user takes over).
  if (state.live?.active && !state.live.manual) return;
  const mustShow = new Set<number>();
  const sel = selectedNode();
  const root = pictureRoot();
  if (sel !== null && (sel === root || tree.isAncestor(root, sel))) mustShow.add(sel);
  const opened = new Set([...state.opened, ...state.zoomOpened]);
  view.rootNode = root;
  state.vis = selectVisible(tree, { ...DEFAULT_LOD, budget: settings.quality.budget }, { opened, closed: state.closed, wide: state.wide, mustShow, root });
  view.sync(tree, state.vis, animate);
  status();
  key();
  sizeKey();
  crumbs();
  drawMinimap();
}

function zoomDetail(): void {
  const tree = state.tree;
  const vis = state.vis;
  if (!tree || !vis || state.replay.running || settings.view !== "map" || (state.live?.active && !state.live.manual)) return;
  let changed = false;
  for (const n of [...state.zoomOpened]) {
    const r = view.pixelRadius(nodeKey(n));
    if (!vis.byKey.has(nodeKey(n)) || r < CLOSE_PX) {
      state.zoomOpened.delete(n);
      changed = true;
    }
  }
  const want: [number, number][] = [];
  for (const item of vis.items) {
    const i = item.node;
    if (i < 0 || item.open || tree.kind[i] !== KIND.dir || tree.childCount[i] === 0 || state.closed.has(i)) continue;
    const r = view.pixelRadius(item.key);
    if (r >= OPEN_PX && view.onScreen(item.key)) want.push([r, i]);
  }
  want.sort((a, b) => b[0] - a[0]);
  for (const [, i] of want.slice(0, 12)) {
    state.zoomOpened.add(i);
    changed = true;
  }
  if (changed) {
    refresh(true);
    if (want.length > 0) setTimeout(zoomDetail, 450);
  }
}

// ---------- selection, drawer, focus ----------

function select(key: string | null): void {
  hideMenu();
  state.selected = key;
  view.setSelected(key);
  if (key) openDrawer();
  else closeDrawer();
  crumbs();
  if (settings.view === "files") renderList();
}

function openDrawer(): void {
  renderDrawer();
  const d = byId("drawer");
  d.classList.add("open");
  d.setAttribute("aria-hidden", "false");
  app.classList.add("drawer-on");
  if (window.innerWidth < 900) app.classList.remove("no-side");
}

function closeDrawer(): void {
  const d = byId("drawer");
  d.classList.remove("open");
  d.setAttribute("aria-hidden", "true");
  app.classList.remove("drawer-on");
}

function renderDrawer(): void {
  const tree = state.tree;
  if (!tree) return;
  const k = state.selected;
  const item = k ? state.vis?.byKey.get(k) : undefined;
  renderDetails(byId("drawer"), tree, view.pal, view.mode, pictureRoot(), item?.group ? null : selectedNode(), item?.group ?? null, actions);
}

function toggle(key: string): void {
  const vis = state.vis;
  if (!vis) return;
  const item = vis.byKey.get(key);
  if (!item) return;
  if (item.group) {
    state.wide.add(item.group.parent);
    refresh(true);
    return;
  }
  toggleNode(item.node);
}

function toggleNode(i: number): void {
  const tree = state.tree;
  if (!tree || tree.kind[i] !== KIND.dir) return;
  if (settings.view !== "map") {
    goFolder(i);
    return;
  }
  takeOver();
  if (state.vis?.open.has(i)) {
    state.closed.add(i);
    state.opened.delete(i);
    state.zoomOpened.delete(i);
    state.wide.delete(i);
    for (const z of [...state.zoomOpened]) if (tree.isAncestor(i, z)) state.zoomOpened.delete(z);
  } else {
    state.closed.delete(i);
    state.opened.add(i);
  }
  refresh(true);
  if (state.selected) renderDrawer();
}

let focusTimers: number[] = [];
function clearFocusTimers(): void {
  for (const t of focusTimers) clearTimeout(t);
  focusTimers = [];
}

/** Make an entry visible (opening the way to it), select it and fly there. */
function reveal(i: number): void {
  if (state.replay.running) finishReplay();
  const tree = state.tree;
  if (!tree || i < 0 || i >= tree.n) return;
  if (settings.view !== "map") {
    goFolder(i === 0 ? 0 : tree.parent[i], i);
    return;
  }
  takeOver();
  const root = pictureRoot();
  if (i !== root && !tree.isAncestor(root, i)) state.focusRoot = null;
  // Stop following the growing frame before flying: the target must not move under the camera.
  userMoved = true;
  view.freeze(true);
  for (const a of tree.ancestors(i)) state.closed.delete(a);
  state.selected = nodeKey(i);
  refresh(true);
  view.setSelected(state.selected);
  openDrawer();
  crumbs();
  clearFocusTimers();
  // Fly once the new nodes have a place (they start at their folder and move out).
  focusTimers.push(window.setTimeout(() => view.focus(nodeKey(i)), 450));
}

/**
 * From the lists: open the map on this entry. A folder with something inside becomes the centre
 * (only it and what is in it are drawn); a file or empty folder is shown in its folder's map.
 */
function showOnMap(i: number): void {
  const tree = state.tree;
  if (!tree || i < 0 || i >= tree.n) return;
  setViewMode("map");
  if (tree.kind[i] === KIND.dir && tree.childCount[i] > 0) focusOn(i);
  else {
    const up = tree.parent[i];
    if (up > 0) focusOn(up);
    reveal(i);
  }
}

/** Make a folder the centre of the picture ("local graph"). null goes back to everything. */
function focusOn(i: number | null): void {
  const tree = state.tree;
  if (!tree) return;
  if (settings.view !== "map") {
    goFolder(i ?? 0);
    return;
  }
  takeOver();
  state.focusRoot = i;
  state.zoomOpened.clear();
  state.wide.clear();
  state.selected = i === null ? null : nodeKey(i);
  clearFocusTimers();
  view.reset();
  view.setSelected(null);
  userMoved = false;
  refresh(true);
  if (state.selected) {
    view.setSelected(state.selected);
    openDrawer();
  } else closeDrawer();
  settle();
}

// ---------- the two ways to look: the list (simple) and the map (graph) ----------

/** The top of what was scanned: a single drive or folder opens straight into it. */
function listRoot(): number {
  const tree = state.tree;
  if (!tree || tree.n < 2) return 0;
  if (state.live || (state.data && state.data.roots.length === 1)) return 1;
  return 0;
}

function curFolder(): number {
  const tree = state.tree;
  const f = state.folder;
  if (tree && f >= 0 && f < tree.n && tree.kind[f] === KIND.dir) return f;
  return listRoot();
}

/** Show a folder in the list; `pick` selects one of its entries (for search and findings). */
function goFolder(i: number, pick: number | null = null): void {
  const tree = state.tree;
  if (!tree || i < 0 || i >= tree.n) return;
  hideMenu();
  // From the Overview, Home or the Library, opening something shows it in the list.
  if (settings.view !== "files" && settings.view !== "map") {
    settings.view = "files";
    saveSettings();
    applyViewMode();
  }
  state.folder = i;
  state.selected = pick === null ? null : nodeKey(pick);
  view.setSelected(null);
  if (pick !== null) openDrawer();
  else closeDrawer();
  renderList();
  crumbs();
  if (pick !== null) explorer.reveal(pick);
  explorer.focus();
}

function renderList(): void {
  const tree = state.tree;
  if (settings.view !== "files" || !tree || tree.n === 0) return;
  explorer.show(tree, curFolder(), selectedNode(), view.pal, view.mode);
}

/** "Now" for "how long ago": the scan's own time (a saved file is judged as of when it was made). */
function scanNow(): number {
  return state.live ? Date.now() / 1000 : state.data?.created ?? Date.now() / 1000;
}

function renderOverview(force = false): void {
  const tree = state.tree;
  if (settings.view !== "overview" || !tree || tree.n === 0) return;
  const sortRoot = state.sortRoot >= 0 && state.sortRoot < tree.n ? state.sortRoot : -1;
  overview.show(tree, scanNow(), sortRoot, Boolean(state.live?.active), force);
}

/** Draw the Apps view (the grid, or one app's page). */
function renderAppsView(force = false): void {
  const tree = state.tree;
  if (settings.view !== "apps" || !tree || tree.n === 0) return;
  appsView.show(tree, scanNow(), force);
}

/** "scanned today", "scanned 3 days ago" (a saved file: when it was made). */
function scannedText(): string {
  if (state.live) return state.live.active ? "scanning now" : "scanned just now";
  const made = state.data?.created;
  return made ? `scanned ${ago(made, Date.now() / 1000)}` : "a saved scan";
}

/** Draw Home (the calm first screen). */
function renderHome(force = false): void {
  const tree = state.tree;
  if (settings.view !== "home" || !tree || tree.n === 0) return;
  home.show(tree, scanNow(), scannedText(), force);
  askDrive();
  // How much is waiting in the holding folder (read once; the Removed tab keeps it current).
  if (!removedAsked && cleaningOn) {
    removedAsked = true;
    void listCleanups().then(noteRemoved).catch(() => undefined);
  }
}

/** Draw the guided "Free up space". */
function renderFree(force = false): void {
  const tree = state.tree;
  if (settings.view !== "free" || !tree || tree.n === 0) return;
  free.show(tree, scanNow(), force);
}

/** Draw whichever flat view is showing (Home, Free up space, Overview, Apps or Files). */
function renderFlat(): void {
  if (settings.view === "home") renderHome();
  else if (settings.view === "free") renderFree();
  else if (settings.view === "files") renderList();
  else if (settings.view === "overview") renderOverview();
  else if (settings.view === "apps") renderAppsView();
}

/** The user moved around the map while a scan runs: from now on show their view, not the paced reveal. */
function takeOver(): void {
  const s = state.live;
  if (s?.active && !s.manual) s.manual = true;
}

function applyViewMode(): void {
  const files = settings.view === "files";
  app.classList.toggle("files", settings.view !== "map");
  // Files and All the numbers in the calm look keep the side panel for details: hidden until
  // something is picked or More → Clean-up list asks for it (D150, D151, style.css).
  app.classList.toggle("side-ask", files || settings.view === "overview");
  byId("explorer").hidden = !files;
  byId("overview").hidden = settings.view !== "overview";
  byId("appsView").hidden = settings.view !== "apps";
  byId("home").hidden = settings.view !== "home";
  byId("free").hidden = settings.view !== "free";
  // Home, Free up space and the Library are calm: the side panel shows only when asked for.
  app.classList.toggle("calm", CALM_VIEWS.includes(settings.view));
  app.classList.remove("show-side");
  if (CALM_VIEWS.includes(settings.view)) closeDrawer();
  document.querySelectorAll<HTMLButtonElement>("#viewSeg button").forEach((b) => {
    // Free up space is reached from Home, so Home stays lit there.
    const on = b.dataset.view === (settings.view === "free" ? "home" : settings.view);
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

function setViewMode(m: ViewMode): void {
  if (settings.view === m) return;
  settings.view = m;
  saveSettings();
  hideMenu();
  byId("tip").hidden = true;
  applyViewMode();
  // The details panel's buttons differ between the map and the lists.
  renderDrawer();
  const tree = state.tree;
  if (!tree) return;
  if (m === "overview") {
    hideMenu();
    renderOverview(true);
    crumbs();
    return;
  }
  if (m === "apps") {
    renderAppsView(true);
    crumbs();
    return;
  }
  if (m === "home" || m === "free") {
    closeDrawer();
    if (m === "home") renderHome(true);
    else renderFree(true);
    crumbs();
    return;
  }
  if (m === "files") {
    // Open the list where the map was looking.
    const sel = selectedNode();
    const at = state.focusRoot ?? (sel !== null ? (tree.kind[sel] === KIND.dir ? sel : tree.parent[sel]) : -1);
    if (at >= 0) state.folder = at;
    renderList();
    crumbs();
    explorer.focus();
    if (sel !== null) explorer.reveal(sel);
    return;
  }
  // The map: centre it on the folder the list was showing.
  if (state.replay.running) finishReplay();
  const f = curFolder();
  state.focusRoot = f > listRoot() ? f : null;
  const keep = state.selected;
  clearFocusTimers();
  view.reset();
  userMoved = false;
  view.freeze(false);
  if (state.live?.active) state.live.manual = true;
  refresh(false);
  if (keep) {
    state.selected = keep;
    view.setSelected(keep);
    openDrawer();
  }
  crumbs();
  settle();
}

/** The bar that says what is highlighted on the map and how to clear it. */
function selbar(): void {
  const bar = byId("selbar");
  const tree = state.tree;
  const sel = selectedNode();
  const focus = state.focusRoot;
  if (!tree || settings.view !== "map" || (sel === null && focus === null)) {
    bar.hidden = true;
    return;
  }
  const name = (i: number): string => (i === 0 ? "This PC" : tree.names[i].replace(/[\\/]+$/, "") || tree.names[i]);
  const text = byId("selText");
  clear(text);
  if (sel !== null) text.append("Highlighted: ", h("b", {}, name(sel)), h("span", { class: "quiet" }, " and the way to it; the rest is dimmed."));
  else if (focus !== null) text.append("Showing only ", h("b", {}, name(focus)), ".");
  byId("selClear").textContent = sel !== null ? "Clear selection" : "Show everything";
  byId("selAll").hidden = !(sel !== null && focus !== null);
  bar.hidden = false;
}

// ---------- App icons (desktop app: read from each app's own program or icon file) ----------
const iconCache = new Map<string, string | null>();
const iconWanted = new Set<string>();
let iconTimer = 0;

/** The icon of `owner` when it is loaded; otherwise ask for it (once) and return nothing. */
function appIconFor(owner: number): string | undefined {
  const loc = state.tree?.owners[owner]?.icon;
  if (!loc || !isDesktop()) return undefined;
  const got = iconCache.get(loc);
  if (got !== undefined) return got ?? undefined;
  iconWanted.add(loc);
  if (!iconTimer) iconTimer = window.setTimeout(loadIcons, 30);
  return undefined;
}

async function loadIcons(): Promise<void> {
  iconTimer = 0;
  const list = [...iconWanted].filter((l) => !iconCache.has(l)).slice(0, 400);
  iconWanted.clear();
  if (!list.length) return;
  for (const l of list) iconCache.set(l, null); // asked: never twice
  try {
    const urls = await appIcons(list);
    list.forEach((l, k) => iconCache.set(l, urls[k] ?? null));
  } catch {
    /* no icons: the coloured dots stay */
  }
  if (state.tab === "apps") renderSide();
  renderAppsView(true);
}

const viewer = new Viewer((node) => {
  if (settings.view !== "files" && settings.view !== "map") setViewMode("files");
  reveal(node);
});

const actions: PanelActions = {
  appIcon: appIconFor,
  preview: (i) => {
    const t = state.tree;
    if (!t) return;
    const { list, at } = viewableSiblings(t, i);
    viewer.open(t, list, at);
  },
  detailsOn: () => settings.details,
  setDetails: (on) => {
    settings.details = on;
    saveSettings();
    renderDrawer();
  },
  now: () => scanNow(),
  reveal,
  toggle: toggleNode,
  focusHere: (i) => focusOn(i),
  showOnMap: (i) => showOnMap(i),
  inMap: () => settings.view === "map",
  showMore: (p) => {
    state.wide.add(p);
    state.opened.add(p);
    refresh(true);
  },
  unpin: (i) => {
    view.unpin(nodeKey(i));
    renderDrawer();
  },
  isPinned: (i) => view.isPinned(nodeKey(i)),
  isOpen: (i) => Boolean(state.vis?.open.has(i)),
  focusOwner: (o) => {
    state.owner = o;
    view.setFocusOwner(o);
    renderSide();
  },
  close: () => select(null),
  pick: picking,
};

// ---------- header: where you are ----------

function crumbs(): void {
  const el = byId("crumbs");
  const tree = state.tree;
  clear(el);
  if (!tree) return;
  selbar();
  if (settings.view !== "map") {
    const f = curFolder();
    const chain = f > 0 ? [...tree.ancestors(f), f].filter((a) => a !== 0) : [];
    const all = h("button", { onclick: () => goFolder(0) }, "This PC");
    if (chain.length === 0) all.setAttribute("aria-current", "page");
    el.append(all);
    for (const a of chain) {
      el.append(h("span", { class: "sep", attrs: { "aria-hidden": "true" } }, "/"));
      const b = h("button", { onclick: () => goFolder(a), title: tree.path(a) }, tree.names[a].replace(/[\\/]+$/, "") || tree.names[a]);
      if (a === f) b.setAttribute("aria-current", "page");
      el.append(b);
    }
    fitCrumbs();
    return;
  }
  const target = selectedNode() ?? pictureRoot();
  const chain = target > 0 ? [...tree.ancestors(target), target].filter((a) => a !== 0) : [];
  const all = h("button", { onclick: () => (state.focusRoot !== null ? focusOn(null) : select(null)) }, "This PC");
  if (chain.length === 0) all.setAttribute("aria-current", "page");
  el.append(all);
  for (const a of chain) {
    el.append(h("span", { class: "sep", attrs: { "aria-hidden": "true" } }, "/"));
    const b = h("button", { onclick: () => reveal(a), title: tree.path(a) }, tree.names[a].replace(/[\\/]+$/, "") || tree.names[a]);
    if (a === target) b.setAttribute("aria-current", "page");
    el.append(b);
  }
  fitCrumbs();
}

/** Long paths: crumbs that do not fit leave from the left, whole, behind one « button that goes to
 * the deepest of them; no crumb is ever shown cut (D151). Redone when the window changes size. */
function fitCrumbs(): void {
  const el = byId("crumbs");
  el.querySelector(".crumb-more")?.remove();
  const kids = [...el.children] as HTMLElement[];
  for (const k of kids) k.hidden = false;
  if (el.scrollWidth <= el.clientWidth + 1) return;
  const more = h("button", { class: "crumb-more" }, "«");
  el.prepend(more);
  for (let k = 0; k < kids.length && el.scrollWidth > el.clientWidth + 1; k++) kids[k].hidden = true;
  // A separator left in front of the first crumb still shown goes too.
  const first = kids.find((k) => !k.hidden);
  if (first?.classList.contains("sep")) first.hidden = true;
  const earlier = kids.filter((k) => k.hidden && k.tagName === "BUTTON");
  more.title = `Earlier folders: ${earlier.map((k) => k.textContent ?? "").join(" / ")}`;
  more.setAttribute("aria-label", "Earlier folders");
  more.setAttribute("aria-haspopup", "menu");
  // A menu of every hidden folder, so none of them can only be reached by widening the window (F19).
  more.addEventListener("click", (e) => {
    e.stopPropagation(); // a click outside the menu closes it
    const menu = byId("menu");
    const at = more.getBoundingClientRect();
    clear(menu);
    for (const k of earlier) menu.append(h("button", { attrs: { role: "menuitem" }, onclick: () => { hideMenu(); k.click(); } }, k.textContent ?? ""));
    menu.hidden = false;
    menu.style.left = `${at.left}px`;
    menu.style.top = `${at.bottom + 4}px`;
    (menu.firstElementChild as HTMLElement | null)?.focus();
  });
}
addEventListener("resize", () => fitCrumbs());

// ---------- side column ----------

/** What the scan could not read, and why. */
function renderUnreadable(): void {
  const el = byId("tab-unread");
  clear(el);
  const n = state.unreadableCount;
  el.append(
    h("p", { class: "lead" }, n === 1 ? "1 entry could not be read" : `${count(n)} entries could not be read`),
    h("p", { class: "quiet" }, "Usually folders Windows keeps to itself, or another user's files. Their size is not in the totals. Nothing was changed."),
  );
  const ol = h("ol", { class: "rows" });
  for (const u of state.unreadable) {
    const node = state.live?.lt?.find(u.path) ?? -1;
    const row = h("button", { class: "row plain", title: u.path, onclick: () => (node >= 0 ? reveal(node) : undefined) },
      h("span", { class: "title" }, u.path.split(/[\\/]/).pop() || u.path),
      h("span", { class: "path" }, u.path),
      h("span", { class: "why" }, u.why));
    if (node < 0) row.setAttribute("aria-disabled", "true");
    ol.append(h("li", {}, row));
  }
  el.append(ol);
  if (n > state.unreadable.length) el.append(h("p", { class: "quiet" }, `The first ${count(state.unreadable.length)} are listed.`));
}

// ---------- removing: the selection bar, the review, the Removed tab ----------

function pickedNodes(): number[] {
  const t = state.tree;
  if (!t) return [];
  return outermost(t, [...picks.keys()].filter((i) => i > 0 && i < t.n));
}

function pickbar(): void {
  const bar = byId("pickbar");
  const t = state.tree;
  const nodes = pickedNodes();
  if (!t || nodes.length === 0 || !canPickNow()) {
    bar.hidden = true;
    return;
  }
  const bytes = nodes.reduce((a, i) => a + going(t, i).bytes, 0);
  byId("pickText").textContent = `${count(nodes.length)} selected · ${human(bytes)}`;
  bar.hidden = false;
}

const GROUP_LABEL: Record<string, string> = {
  safe: "Can go: made again by its app, or never needed again",
  probably_safe: "Look first: tick each one you have checked",
  your_call: "Your own files",
  never: "Will not be removed",
};

/** The review's "When should the space come back?" (D156): "keep" (the default), "now", or "" when
 * nothing is chosen yet (a nearly full drive asks the person to choose). */
function reviewWhen(): "keep" | "now" | "" {
  if (byId("whenBox").hidden) return "keep";
  const v = document.querySelector<HTMLInputElement>('input[name="rvWhen"]:checked')?.value;
  return v === "keep" || v === "now" ? v : "";
}

/** The day removed items are deleted for good if kept, as "19 January". */
function keptUntil(): string {
  return new Date(Date.now() + settings.retention * 86_400_000).toLocaleDateString(undefined, { day: "numeric", month: "long" });
}

/** Bytes the review window would remove. */
let reviewBytes = 0;
/** Bytes deleted for good since Rhizome was opened. */
let deletedNow = 0;
/** Said once the review window is closed: behind it, an Undo cannot be pressed. */
let afterReview: (() => void) | null = null;

/** What an entry is called in the review: its title in the clean-up list, or its own name. */
function pickName(t: Tree, i: number): string {
  const e = eligibility(t, i);
  const title = e.group === "safe" || e.group === "probably_safe" ? ownTitle(t, i) : "";
  return title ? titleWithOwner(title, whose(t, i)) : placeName(t.path(i));
}
/** The names removed things were shown with, by path, for the messages when they are put back. */
const shownNames = new Map<string, string>();

/** Go to the first thing that still has to be done before Remove works. */
function showTodo(): void {
  const next = document.querySelector<HTMLInputElement>("#reviewList .rv-tick input:not(:checked)")
    ?? (reviewWhen() === "" ? document.querySelector<HTMLInputElement>('input[name="rvWhen"]') : byId<HTMLInputElement>("ownOk"));
  next?.scrollIntoView({ block: "center" });
  next?.focus();
}

/** Less than 10 GB or a tenth of the drive free: keeping removed items frees nothing it needs now. */
function nearlyFull(): boolean {
  return Boolean(driveNow && driveNow.free < Math.max(10e9, driveNow.total * 0.1));
}

/** Can it go on? `todo`: what the person still has to do first, in words ("" when nothing). */
function reviewReady(): { ok: boolean; own: boolean; todo: string } {
  const t = state.tree;
  if (!t) return { ok: false, own: false, todo: "" };
  let any = false;
  let own = false;
  let unticked = 0;
  for (const i of pickedNodes()) {
    const g = eligibility(t, i).group;
    if (g === "never") continue;
    any = true;
    if (g === "your_call") own = true;
    if (g === "probably_safe" && !picks.get(i)) unticked++;
  }
  const fresh = scanAgeMinutes() < SCAN_FRESH_MINUTES;
  const todo = !any || !fresh ? ""
    : unticked ? `Tick “I checked this” on the ${counted(unticked, "item")} marked Look first`
      : reviewWhen() === "" ? "Choose when the space should come back"
        : own && !byId<HTMLInputElement>("ownOk").checked ? "Tick the line about your own files" : "";
  return { ok: any && fresh && !todo, own, todo };
}

function renderReview(): void {
  const t = state.tree;
  const list = byId("reviewList");
  clear(list);
  if (!t) return;
  const nodes = pickedNodes();
  // Only what will really go: newer files stay in an "older than N days" folder (D157).
  const size = new Map(nodes.map((i) => [i, going(t, i).bytes]));
  const sizeOf = (i: number): number => size.get(i) ?? 0;
  const groups = new Map<string, number[]>();
  for (const i of nodes) {
    const g = eligibility(t, i).group;
    groups.set(g, [...(groups.get(g) ?? []), i]);
  }
  let total = 0;
  for (const g of ["safe", "probably_safe", "your_call", "never"]) {
    const items = groups.get(g);
    if (!items?.length) continue;
    const bytes = items.reduce((a, i) => a + sizeOf(i), 0);
    if (g !== "never") total += bytes;
    const sec = h("section", { class: `rv-group rv-${g}` }, h("h3", {}, GROUP_LABEL[g], h("span", { class: "quiet" }, ` ${count(items.length)} · ${human(bytes)}`)));
    for (const i of items.sort((a, b) => sizeOf(b) - sizeOf(a))) {
      const e = eligibility(t, i);
      const name = pickName(t, i);
      const says = g === "never" ? e.why : g === "your_call" ? "Your own file or folder: Rhizome has no opinion on it." : about(t, i, e.why);
      const row = h("div", { class: "rv-row" },
        g === "probably_safe" ? (() => {
          const c = h("input", { attrs: { type: "checkbox", "aria-label": `I checked this: ${name}` } });
          c.checked = Boolean(picks.get(i));
          c.addEventListener("change", () => { picks.set(i, c.checked); updateReviewButton(); });
          return h("label", { class: "rv-tick" }, c, "I checked this");
        })() : null,
        h("div", { class: "rv-main" },
          h("b", {}, name),
          h("span", { class: "path" }, t.path(i)),
          says ? h("span", { class: "quiet" }, says) : null,
          g !== "never" && e.reason && inUseNote(e.reason) ? h("span", { class: "quiet" }, inUseNote(e.reason)) : null),
        h("span", { class: "rv-size" }, human(sizeOf(i))),
        h("button", { class: "rv-x", title: "Leave it out", attrs: { "aria-label": `Leave out: ${name}` }, onclick: () => {
          const at = [...list.querySelectorAll(".rv-x")].indexOf(document.activeElement as Element);
          picks.delete(i); pickbar(); renderReview(); renderFlat(); renderSide();
          // The list was drawn again: go on at the next one.
          const left = list.querySelectorAll<HTMLElement>(".rv-x");
          (left[Math.min(Math.max(0, at), left.length - 1)] ?? byId("reviewCancel")).focus();
        } }, "×"));
      sec.append(row);
    }
    list.append(sec);
  }
  reviewBytes = total;
  const warn = byId("reviewWarn");
  const age = scanAgeMinutes();
  warn.textContent = age >= SCAN_FRESH_MINUTES
    ? `This scan is ${count(age)} minutes old. Scan again before removing, so Rhizome judges what is on the disk now.`
    : total > 200 * 1e9
      ? `That is a lot: ${human(total)} in total. Look through the list once more before you go on.`
      : "";
  warn.hidden = !warn.textContent;
  // When the space comes back (F03, D156): removed items stay on the same drive until they are
  // deleted for good, so say when, and offer to delete them now. Own files always wait.
  const own = Boolean(groups.get("your_call")?.length);
  const canNow = Boolean(groups.get("safe")?.length || groups.get("probably_safe")?.length);
  const days = settings.retention;
  const date = keptUntil();
  byId("whenBox").hidden = !canNow;
  clear(byId("whenKeep"));
  byId("whenKeep").append(h("b", {}, `Keep them ${count(days)} days`), `: you can put them back. They still take up space until ${date}, when they are deleted for good.`);
  clear(byId("whenNow"));
  byId("whenNow").append(h("b", {}, "Delete them for good now"), " and get the space back today. They cannot be put back.");
  const whenNote = [
    nearlyFull() ? `Your drive is nearly full, and kept items still take space until ${date}. Choose one.` : "",
    own ? `Your own files are always kept ${count(days)} days, so you can put them back.` : "",
  ].filter(Boolean).join(" ");
  byId("whenNote").textContent = whenNote;
  byId("whenNote").hidden = !whenNote;
  byId("reviewNote").textContent = canNow
    ? "Each item is checked again right before it goes; anything that changed or is in use is skipped."
    : `Removed items are kept ${count(days)} days, until ${date}, so you can put them back from the Removed tab. They still take space on the drive until then. Each item is checked again right before it moves; anything that changed or is in use is skipped.`;
  byId("ownBox").hidden = !own;
  updateReviewButton();
}

function updateReviewButton(): void {
  const { ok, own, todo } = reviewReady();
  const now = reviewWhen() === "now";
  byId("reviewTotal").textContent = `${human(reviewBytes)} will be ${now && !own ? "deleted for good" : "removed"}`;
  // A greyed-out button says why, and the words lead there.
  byId("reviewWhy").textContent = todo ? `${todo} to go on` : "";
  byId("reviewWhy").hidden = !todo;
  const go = byId<HTMLButtonElement>("reviewGo");
  go.disabled = !ok;
  // Deleting for good, like removing own files, needs a hold (D153).
  go.classList.toggle("hold", own || now);
  go.classList.toggle("primary", !now);
  go.classList.toggle("danger", now);
  go.querySelector(".label")!.textContent = now ? "Hold to delete for good" : own ? "Hold to remove" : "Remove";
  go.title = own || now ? "Press and hold for 1.5 seconds" : "";
}

function openReview(): void {
  afterReview = null;
  byId("reviewTitle").textContent = "Review before removing";
  byId<HTMLInputElement>("ownOk").checked = false;
  // Keep is the default; with a nearly full drive nothing is chosen, and the person picks (D156).
  document.querySelectorAll<HTMLInputElement>('input[name="rvWhen"]').forEach((r) => { r.checked = r.value === "keep" && !nearlyFull(); });
  byId("reviewProgress").hidden = true;
  byId("reviewResult").hidden = true;
  for (const id of ["reviewList", "reviewNote"]) byId(id).hidden = false;
  byId<HTMLButtonElement>("reviewGo").hidden = false;
  byId<HTMLButtonElement>("reviewCancel").textContent = "Cancel";
  renderReview();
  byId<HTMLDialogElement>("review").showModal();
}

/** Removing is running in the review window. It cannot be stopped halfway, so the window has no
 * Cancel or Close then, Escape does nothing, and the list and choices cannot be changed (D159). */
let reviewBusy = false;
function setReviewBusy(on: boolean): void {
  reviewBusy = on;
  byId("reviewCancel").hidden = on;
  byId("reviewClose").hidden = on;
  for (const id of ["reviewList", "whenBox", "ownBox"]) byId(id).inert = on;
}

async function doRemove(): Promise<void> {
  const t = state.tree;
  if (!t || !reviewReady().ok) return;
  const nodes = pickedNodes().filter((i) => eligibility(t, i).group !== "never");
  const byPath = new Map(nodes.map((i) => [t.path(i).toLowerCase(), i]));
  for (const i of nodes) shownNames.set(t.path(i).toLowerCase(), pickName(t, i));
  const ownOk = byId<HTMLInputElement>("ownOk").checked;
  // Each tick goes only with the items it was given for.
  const request = (i: number): PickRequest => {
    const g = eligibility(t, i).group;
    return { path: t.path(i), checked: g === "probably_safe" && Boolean(picks.get(i)), understood: g === "your_call" && ownOk };
  };
  // "Delete them for good now" (D156): removed as usual, then that cleanup is emptied at once by
  // the engine (deleting only inside its holding folder). Own files are always kept.
  const deleteNow = reviewWhen() === "now";
  const keepDays = settings.retention;
  const nowNodes = deleteNow ? nodes.filter((i) => eligibility(t, i).group !== "your_call") : [];
  const keepNodes = nodes.filter((i) => !nowNodes.includes(i));
  byId<HTMLButtonElement>("reviewGo").hidden = true;
  byId("reviewWhy").hidden = true;
  setReviewBusy(true);
  byId("reviewProgress").hidden = false;
  byId("reviewStep").textContent = "Checking and moving…";
  const progress = (d: number, n: number): void => {
    byId("reviewFill").style.width = `${n ? (d / n) * 100 : 100}%`;
    byId("reviewStep").textContent = `${count(d)} of ${count(n)}`;
  };
  const nodesOf = (held: [string, number][]): number[] => held.flatMap(([p]) => {
    const i = byPath.get(p.toLowerCase());
    return i === undefined ? [] : going(t, i).nodes;
  });
  try {
    const skipped: [string, string][] = [];
    let deleted = 0;
    let deletedItems = 0;
    let notDeleted = "";
    if (nowNodes.length) {
      const r = await removeItems(nowNodes.map(request), progress, keepDays);
      skipped.push(...r.skipped);
      for (const i of nodesOf(r.held)) detach(t, i);
      if (r.id) {
        byId("reviewStep").textContent = "Deleting for good…";
        const moved = r.held.reduce((a, [, b]) => a + b, 0);
        try {
          deleted = await emptyCleanup(r.id);
          deletedItems = r.held.length;
          deletedNow += deleted;
          // Anything that could not be deleted now (in use) stays in the Removed tab.
          if (deleted < moved) notDeleted = `${human(moved - deleted)} could not be deleted now (a program may be using it). It is still in the Removed tab, so you can try again later.`;
        } catch (err) {
          notDeleted = `They were removed but not deleted for good (${String(err)}). They are kept in the Removed tab.`;
        }
      }
    }
    let kept: Removal = { id: "", held: [], skipped: [] };
    if (keepNodes.length) {
      kept = await removeItems(keepNodes.map(request), progress, keepDays);
      skipped.push(...kept.skipped);
      const gone = nodesOf(kept.held);
      for (const i of gone) detach(t, i);
      if (kept.id) removedNodes.set(kept.id, gone);
    }
    picks.clear();
    const keptBytes = kept.held.reduce((a, [, b]) => a + b, 0);
    const date = keptUntil();
    const res = byId("reviewResult");
    clear(res);
    if (deletedItems) res.append(h("p", { class: "lead" }, `Deleted for good: ${human(deleted)} freed.`));
    if (kept.held.length) {
      res.append(h("p", { class: deletedItems ? "" : "lead" }, `Removed ${counted(kept.held.length, "item")} (${human(keptBytes)}).`),
        h("p", { class: "quiet" }, `They are kept until ${date}, so you can put them back from the Removed tab. Your drive gets this space back then, when they are deleted for good. To free it sooner, delete them for good in the Removed tab.`));
    }
    if (notDeleted) res.append(h("p", { class: "warn" }, notDeleted));
    if (!deletedItems && !kept.held.length) res.append(h("p", { class: "lead" }, "Nothing was removed."));
    if (skipped.length) {
      res.append(h("p", {}, `${count(skipped.length)} skipped:`));
      // A skipped file is no failure (F14).
      if (skipped.some(([, why]) => /in use|locked/.test(why))) res.append(h("p", { class: "quiet" }, "Things a program is using right now are skipped. That is normal, and nothing is wrong. To remove them too, close your apps or restart the computer, then try again."));
      const ul = h("ul", { class: "rv-skipped" });
      for (const [p, why] of skipped.slice(0, 100)) ul.append(h("li", {}, h("span", { class: "path" }, p), h("span", { class: "quiet" }, why)));
      res.append(ul);
    }
    // Where to find them (F13): the Removed tab is out of sight in the calm look.
    const leave = (then: () => void) => (): void => { afterReview = null; byId<HTMLDialogElement>("review").close(); then(); };
    if (kept.held.length || notDeleted) res.append(h("div", { class: "rv-result-actions" },
      kept.id ? h("button", { onclick: leave(() => void undoCleanup(kept.id)) }, kept.held.length === 1 ? "Put it back" : "Put them back") : null,
      h("button", { onclick: leave(openRemovedTab) }, "See what was removed")));
    byId("reviewTitle").textContent = deletedItems || kept.held.length ? "Done" : "Nothing was removed";
    res.hidden = false;
    // The button that had the focus is gone. Not to Done: a key still held down would press it.
    res.tabIndex = -1;
    res.style.outline = "none"; // text, not a control: no ring around it
    res.focus();
    byId("reviewProgress").hidden = true;
    byId("reviewTotal").textContent = "";
    for (const id of ["reviewList", "reviewNote", "ownBox", "whenBox"]) byId(id).hidden = true;
    byId<HTMLButtonElement>("reviewCancel").textContent = "Done";
    pickbar();
    renderFlat();
    refresh(false);
    renderSide();
    spaceChanged();
    if (kept.id) afterReview = () => toastAction(`Removed ${human(keptBytes)}, kept until ${date}.`, "Undo", () => void undoCleanup(kept.id));
  } catch (err) {
    byId("reviewProgress").hidden = true;
    showError(String(err));
    byId<HTMLButtonElement>("reviewGo").hidden = false;
    updateReviewButton();
  } finally {
    setReviewBusy(false);
  }
}

/**
 * Remove folders an app left behind after it was uninstalled from the Library (D133). Rust
 * judges each one again: it must have been that app's in the latest scan, and the app must be
 * gone from Windows' list now. They go to the Removed tab like everything else.
 */
async function removeLeftBehind(app: string, paths: string[]): Promise<Removal> {
  const r = await removeItems(paths.map((path) => ({ path, checked: true, understood: true, leftBehindOf: app })), () => undefined, settings.retention);
  const t = state.tree;
  if (t) {
    const gone = r.held.map(([p]) => findPath(t, p)).filter((i) => i >= 0);
    for (const i of gone) detach(t, i);
    if (r.id) removedNodes.set(r.id, gone);
    renderSide();
  }
  const freed = r.held.reduce((a, [, b]) => a + b, 0);
  spaceChanged();
  if (r.id) toastAction(`Removed ${human(freed)} left behind by ${app}.`, "Undo", () => void undoCleanup(r.id));
  return r;
}

async function undoCleanup(id: string, only: [string, number][] | null = null): Promise<void> {
  try {
    const r = await restoreItems(id, only);
    const t = state.tree;
    // Put back into the picture too, when this session took it out.
    const out = removedNodes.get(id) ?? [];
    const places = r.back.map(([from]) => from.toLowerCase());
    const isBack = (i: number): boolean => {
      const path = (t?.path(i) ?? "").toLowerCase();
      return places.some((p) => path === p || path.startsWith(`${p}\\`));
    };
    const back = t ? out.filter(isBack) : [];
    if (t) for (const i of back) attach(t, i);
    const seen = back.length > 0;
    const rest = out.filter((i) => !back.includes(i));
    if (rest.length) removedNodes.set(id, rest);
    else removedNodes.delete(id);
    renderFlat();
    refresh(false);
    renderSide();
    spaceChanged();
    const note = r.problems.length ? ` ${count(r.problems.length)} could not: ${r.problems[0].why}` : "";
    const one = r.back.length === 1;
    const done = r.back.length ? `Put back ${one ? shownNames.get(places[0]) ?? placeName(r.back[0][0]) : `${count(r.back.length)} items`}.${seen ? "" : ` Scan again to see ${one ? "it" : "them"} in the views.`}` : "Nothing was put back.";
    toast(`${done}${renamedText(r.renamed)}${note}`);
  } catch (err) {
    showError(String(err));
  }
}

/** A toast with one button (for Undo). */
function toastAction(message: string, label: string, run: () => void): void {
  const t = byId("toast");
  clear(t);
  t.append(message, " ", h("button", { class: "textlink", onclick: () => { t.hidden = true; run(); } }, label));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 12000);
}

/** How long a hold-to-confirm button must be held. */
const HOLD_MS = 1500;
/**
 * Two clicks closer together than this are one double-click, not two decisions (F01, D153). Older
 * people double-click buttons by habit, so a "click again to confirm" must not accept them.
 */
const SECOND_CLICK_MS = 700;
/** Stops the hold in progress (only one can be held at a time); set while a button is held. */
let stopHold: (() => void) | null = null;
window.addEventListener("blur", () => stopHold?.());
document.addEventListener("visibilitychange", () => stopHold?.());

/**
 * Hold-to-confirm (D153). A button with the class "hold" runs only after it is held for 1.5 s,
 * with the mouse, a finger, Enter or Space; letting go early, leaving the button, a cancelled
 * touch, switching windows or the button being redrawn stops it, and a click or a double-click
 * does nothing, so a double-click can never confirm. Letting go early says to keep holding.
 * A screen reader that presses the button for its user (a click that comes from no mouse and no
 * key) asks again instead: "Press again", which counts only from 0.7 s after the first press.
 * Without the class (#reviewGo with no own files) the button is an ordinary click.
 */
function bindHold(button: HTMLButtonElement, run: () => void): void {
  const required = (): boolean => button.classList.contains("hold");
  const label = (): HTMLElement | null => button.querySelector<HTMLElement>(".label");
  let timer = 0;
  let startedAt = 0;
  let keyAt = -1e9; // when Enter or Space last went down or up on this button
  let askedAt = 0; // screen readers: when "Press again" was asked
  let hintTimer = 0;
  let plain = "";
  const say = (text: string, ms: number): void => {
    const l = label();
    if (!l) return;
    if (!hintTimer) plain = l.textContent ?? "";
    l.textContent = text;
    clearTimeout(hintTimer);
    hintTimer = window.setTimeout(() => {
      hintTimer = 0;
      askedAt = 0;
      if (l.isConnected) l.textContent = plain;
    }, ms);
  };
  const stop = (early = false): void => {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
    button.classList.remove("holding");
    if (stopHold === halt) stopHold = null;
    if (early && performance.now() - startedAt < HOLD_MS) say("Keep holding until the bar is full", 2500);
  };
  const halt = (): void => stop(false);
  const start = (): void => {
    if (button.disabled || timer || !required()) return;
    stopHold?.();
    startedAt = performance.now();
    button.classList.add("holding");
    stopHold = halt;
    timer = window.setTimeout(() => {
      stop(false);
      // A button that was redrawn or switched off meanwhile does nothing.
      if (button.isConnected && !button.disabled && required()) run();
    }, HOLD_MS);
  };
  button.addEventListener("click", (e) => {
    if (button.disabled) return;
    if (!required()) {
      run();
      return;
    }
    // Mouse, touch and pen clicks (detail 1, 2, ...) never confirm: only holding does. A click
    // with detail 0 right after Enter or Space is that key's own click, already handled.
    if (e.detail !== 0 || performance.now() - keyAt < 250) return;
    const now = performance.now();
    if (askedAt && now - askedAt >= SECOND_CLICK_MS) {
      askedAt = 0;
      clearTimeout(hintTimer);
      hintTimer = 0;
      const l = label();
      if (l) l.textContent = plain;
      run();
    } else if (!askedAt) {
      say("Press again to confirm. It cannot be undone.", 10000);
      askedAt = now;
    }
  });
  button.addEventListener("pointerdown", (e) => {
    if (e.button === 0) start();
  });
  button.addEventListener("pointerup", () => stop(true));
  for (const ev of ["pointerleave", "pointercancel", "lostpointercapture", "blur"]) button.addEventListener(ev, halt);
  // A long press on a touch screen opens no menu while holding.
  button.addEventListener("contextmenu", (e) => {
    if (required()) e.preventDefault();
  });
  button.addEventListener("keydown", (e) => {
    if (!required() || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    keyAt = performance.now();
    if (!e.repeat) start();
  });
  button.addEventListener("keyup", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (required()) e.preventDefault();
    keyAt = performance.now();
    stop(true);
  });
}

/** A hold-to-confirm button (see `bindHold`) with its filling bar. */
function holdButton(text: string, run: () => void, cls = ""): HTMLButtonElement {
  const b = h("button", { class: `holdbtn hold ${cls}`.trim(), title: "Press and hold for 1.5 seconds" },
    h("span", { class: "fill", attrs: { "aria-hidden": "true" } }), h("span", { class: "label" }, text)) as HTMLButtonElement;
  bindHold(b, run);
  return b;
}

/** Bytes still held in a cleanup. */
function heldBytes(c: CleanupInfo): number {
  return c.items.filter((i) => i.state === "held").reduce((a, i) => a + i.bytes, 0);
}

/** How many days this removal is kept: as long as the person was told, or longer (D159). */
function daysKept(c: CleanupInfo): number {
  return keptDays(c.keep_days, settings.retention);
}

/** Cleanups (with something held) that will be deleted for good within `days` days. */
function endingSoon(list: CleanupInfo[], days: number): CleanupInfo[] {
  return list.filter((c) => c.created > 0 && !c.never_expires && heldBytes(c) > 0 && daysLeft(c.created, daysKept(c)) <= days);
}

/** "Today, 5:11 AM", "Yesterday, 8:38 PM", "Mon, 5:11 AM" (this week) or "16 Nov 2026". */
function friendlyWhen(secs: number): string {
  if (secs <= 0) return "—";
  const d = new Date(secs * 1000);
  const now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(now) - day(d)) / 86_400_000);
  if (ago === 0) return `Today, ${time}`;
  if (ago === 1) return `Yesterday, ${time}`;
  if (ago > 1 && ago < 7) return `${d.toLocaleDateString(undefined, { weekday: "long" })}, ${time}`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** The day a cleanup is deleted for good, and how far off that is: "16 Dec (in 12 days)". */
function deleteDay(c: CleanupInfo): string {
  const day = new Date((c.created + daysKept(c) * 86_400) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const left = daysLeft(c.created, daysKept(c));
  return left > 0 ? `${day} (in ${counted(left, "day")})` : `${day} (its time is over)`;
}

/** What a "delete for good" button would delete, by name: the five biggest, and how many more (F04). */
function goesLine(items: CleanupItem[]): HTMLElement {
  const { names, more } = biggestNames(items);
  const p = h("p", { class: "quiet rm-goes" }, "Delete for good would delete: ");
  names.forEach((n, k) => p.append(k === 0 ? "" : k === names.length - 1 && !more ? " and " : ", ", h("b", {}, n)));
  p.append(more ? ` and ${count(more)} more.` : ".");
  return p;
}

/** "packages, caches and webCaches" (at most three names). */
function itemNames(c: CleanupInfo): string {
  const names = heldNames(c.items);
  if (names.length === 1) return names[0];
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} and ${count(names.length - 2)} more`;
}

/** Cleanups being deleted for good or put back right now ("__all": everything), with what is happening. */
const removedBusy = new Map<string, string>();

/** Run a slow Removed-tab action: the card shows it is working, and its buttons wait until it is done. */
function busyWhile(id: string, doing: string, run: () => Promise<void>): void {
  if (removedBusy.size) return;
  removedBusy.set(id, doing);
  void renderRemoved();
  void run().finally(() => {
    removedBusy.delete(id);
    void renderRemoved();
    spaceChanged();
  });
}

/**
 * A "delete for good" button: it deletes only after it is held for 1.5 seconds, so no click or
 * double-click can delete (F01, D153).
 */
function emptyButton(id: string, label: string, run: () => Promise<void>): HTMLElement {
  const b = holdButton(`Hold to delete for good (${label})`, () => {
    if (!removedBusy.size) busyWhile(id, "Deleting for good…", run);
  }, "rm-delete");
  if (removedBusy.size) b.disabled = true;
  return b;
}

/** Say what deleting for good did. What could not be deleted is never passed over: that message
 * stays until it is closed. `why`: the error, when a removal could not be deleted at all. */
function sayDeleted(held: number, freed: number, why = ""): void {
  deletedNow += freed;
  if (why && !freed) showError(why);
  else if (freed < held) showError(deletedText(held, freed));
  else toast(deletedText(held, freed));
}

/** "Deleting for good… / Putting back…" with a spinner. */
function busyLine(doing: string): HTMLElement {
  return h("p", { class: "rm-busy", attrs: { role: "status" } }, h("span", { class: "spinner small" }), doing, h("span", { class: "quiet" }, " Big folders can take a minute; you can keep using Rhizome."));
}

/** Which drawing of the Removed list is the latest: reading takes a moment, and an older one that
 * finishes late must not add itself below the newer one. */
let removedTurn = 0;

async function renderRemoved(): Promise<void> {
  const el = byId("tab-removed");
  const turn = ++removedTurn;
  let list: CleanupInfo[] = [];
  let missing: string[] = [];
  try {
    [list, missing] = await Promise.all([listCleanups(), missingHolding().catch(() => [] as string[])]);
    if (turn !== removedTurn) return;
  } catch (err) {
    if (turn !== removedTurn) return;
    clear(el);
    el.append(h("p", { class: "quiet" }, String(err)));
    return;
  }
  clear(el);
  // Removed items on a drive that is not connected are not listed until it is back.
  if (missing.length) {
    const drives = missing.map((m) => m.slice(0, 2)).join(", ");
    el.append(h("p", { class: "warn" }, `Removed items kept on ${drives} are not shown: Rhizome cannot open that place now. Is the drive connected? If you once ran Rhizome as administrator, run it that way again to see them.`));
  }
  noteRemoved(list);
  const waiting = list.filter((c) => heldBytes(c) > 0 || c.items.some((i) => i.state === "held"));
  const done = list.filter((c) => !waiting.includes(c));
  const total = waiting.reduce((a, c) => a + heldBytes(c), 0);

  // The summary: what can still be restored, and when it goes.
  const head = h("div", { class: "rm-summary" });
  if (!list.length) {
    head.append(h("p", { class: "lead" }, "Nothing removed yet."),
      h("p", { class: "quiet" }, `When you remove something, it waits here for ${settings.retention} days so you can put it back. Then it is deleted for good and the space is freed.`));
    el.append(head);
    return;
  }
  if (waiting.length) {
    const due = (c: CleanupInfo): number => c.created + daysKept(c) * 86_400;
    const first = waiting.filter((c) => c.created > 0 && !c.never_expires).sort((a, b) => due(a) - due(b))[0];
    head.append(h("div", { class: "rm-big" }, h("b", {}, human(total)), h("span", {}, " can still be put back")),
      h("p", { class: "quiet" }, first
        ? `It still takes space on your drive until it is deleted for good: ${waiting.length > 1 ? "the first on" : "on"} ${deleteDay(first)}. Delete it now to free the space today.`
        : "It still takes space on your drive until you delete it for good."),
      waiting.length < 2 ? "" : goesLine(waiting.flatMap((c) => c.items.filter((i) => i.state === "held"))),
      waiting.length < 2 ? "" : h("div", { class: "rm-actions" },
        emptyButton("__all", `all, ${human(total)}`, async () => {
          let freed = 0;
          let why = "";
          for (const c of waiting) {
            try {
              freed += await emptyCleanup(c.id);
              removedNodes.delete(c.id);
            } catch (err) {
              why = String(err);
            }
          }
          sayDeleted(total, freed, why);
        })));
    const all = removedBusy.get("__all");
    if (all) head.append(busyLine(all));
  } else {
    head.append(h("p", { class: "lead" }, "Nothing waiting."),
      h("p", { class: "quiet" }, "Everything you removed has been put back or deleted for good. The history is below."));
  }
  el.append(head);
  const soon = endingSoon(list, 3);
  if (soon.length) el.append(h("p", { class: "warn" }, `${human(soon.reduce((a, c) => a + heldBytes(c), 0))} will be deleted for good within 3 days. Put back anything you still need.`));

  // What can still be put back, newest first.
  if (waiting.length) el.append(h("h3", { class: "rm-h" }, "Can still be put back"));
  for (const c of waiting) {
    const held = c.items.filter((i) => i.state === "held");
    const sec = h("section", { class: "rm-cleanup" },
      h("header", {}, h("b", {}, c.created > 0 ? `Removed ${friendlyWhen(c.created).replace(/^(Today|Yesterday)/, (m) => m.toLowerCase())}` : "Removed earlier"),
        h("span", { class: "quiet" }, c.never_expires ? "Kept until you delete it: Rhizome cannot put all of it back by itself. Put back says what to do by hand." : c.created > 0 ? `Kept ${counted(daysKept(c), "day")}. Deleted for good on ${deleteDay(c)}.` : "Kept until you delete it (its date was lost)")));
    const ul = h("ul", { class: "rm-items" });
    const SHOWN = 200;
    const called = new Map(heldNames(c.items).map((n, k) => [c.items[k], n]));
    for (const [it, n] of called) shownNames.set(it.original.toLowerCase(), n);
    for (const it of held.slice(0, SHOWN)) {
      const name = called.get(it) ?? placeName(it.original);
      ul.append(h("li", {},
        h("div", { class: "rm-what" }, h("b", { title: it.original }, name), h("span", { class: "path", title: it.original }, it.original)),
        h("span", { class: "rm-size" }, human(it.bytes)),
        h("button", { title: `Move it back to ${it.original}`, attrs: { "aria-label": `Put back ${name}`, ...(removedBusy.size ? { disabled: "" } : {}) }, onclick: () => busyWhile(c.id, `Putting back ${name}…`, () => undoCleanup(c.id, [[it.root, it.n]])) }, "Put back")));
    }
    sec.append(ul);
    if (held.length > SHOWN) sec.append(h("p", { class: "quiet" }, `…and ${count(held.length - SHOWN)} more. "Put all back" includes them.`));
    // What is settled already is said below the list, not in it: nothing is left to do there.
    const settled = (state: "restored" | "emptied", says: string): void => {
      const items = c.items.filter((i) => i.state === state);
      if (!items.length) return;
      const names = items.slice(0, 5).map((i) => (called.get(i) ?? placeName(i.original)) + (i.to && i.to !== i.original ? `, now called ${i.to.split(/[\\/]/).pop()}` : ""));
      const more = items.length - names.length;
      sec.append(h("p", { class: "quiet rm-settled", title: items.slice(0, SHOWN).map((i) => i.to || i.original).join("\n") }, `${says}: ${names.join("; ")}${more ? ` and ${count(more)} more` : ""}.`));
    };
    settled("restored", "✓ Back in place");
    settled("emptied", "Deleted for good");
    const bytes = held.reduce((a, i) => a + i.bytes, 0);
    const doing = removedBusy.get(c.id);
    if (doing) sec.append(busyLine(doing));
    sec.append(goesLine(held));
    sec.append(h("div", { class: "rm-actions" },
      held.length > 1 ? h("button", { attrs: removedBusy.size ? { disabled: "" } : {}, onclick: () => busyWhile(c.id, `Putting back ${count(held.length)} items…`, () => undoCleanup(c.id)) }, `Put all ${count(held.length)} back`) : null,
      emptyButton(c.id, human(bytes), async () => {
        try {
          const b = await emptyCleanup(c.id);
          removedNodes.delete(c.id);
          sayDeleted(bytes, b);
        } catch (err) {
          showError(String(err));
        }
      })));
    if (doing) sec.classList.add("busy");
    el.append(sec);
  }

  // History: finished cleanups, one line each, closed by default.
  if (done.length) {
    const hist = h("details", { class: "rm-history" }, h("summary", {}, `History (${count(done.length)})`));
    const ul = h("ul", {});
    for (const c of done) {
      const restored = c.items.every((i) => i.state === "restored");
      const bytes = c.items.reduce((a, i) => a + i.bytes, 0);
      ul.append(h("li", {}, h("span", { class: "rm-when", title: c.created > 0 ? "" : "The date was lost" }, friendlyWhen(c.created)),
        h("span", { class: "rm-names", title: c.items.map((i) => i.original).join("\n") }, itemNames(c)),
        h("span", { class: "quiet" }, `${human(bytes)} · ${restored ? "put back" : "deleted for good"}`)));
    }
    hist.append(ul);
    el.append(hist);
  }
  el.append(h("p", { class: "quiet rm-foot" }, `What you remove from now on is kept ${count(settings.retention)} days, then deleted for good (change it in Settings).`));
}

function bindRemoving(): void {
  byId("pickClear").addEventListener("click", () => {
    picks.clear();
    pickbar();
    renderFlat();
    renderSide();
  });
  byId("pickReview").addEventListener("click", openReview);
  const close = (): void => {
    if (!reviewBusy) byId<HTMLDialogElement>("review").close();
  };
  byId("reviewWhy").addEventListener("click", showTodo);
  byId("review").addEventListener("close", () => {
    const say = afterReview;
    afterReview = null;
    say?.();
  });
  byId("review").addEventListener("cancel", (e) => {
    if (reviewBusy) e.preventDefault();
  });
  // A second Escape would close the window even so; stopping the key itself does not.
  document.addEventListener("keydown", (e) => {
    if (reviewBusy && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  byId("reviewClose").addEventListener("click", close);
  byId("reviewCancel").addEventListener("click", close);
  byId("ownOk").addEventListener("change", updateReviewButton);
  document.querySelectorAll<HTMLInputElement>('input[name="rvWhen"]').forEach((r) => r.addEventListener("change", updateReviewButton));
  bindHold(byId<HTMLButtonElement>("reviewGo"), () => void doRemove());
  bindHold(byId<HTMLButtonElement>("expireGo"), () => {
    const go = expireRun;
    expireRun = null;
    go?.();
  });
}

/** Find out whether removing is available, and empty old cleanups. */
async function setupCleaning(): Promise<void> {
  if (!isDesktop() && params.has("cleaning")) {
    // Browser checks: a pretend engine that judges paths like the real one.
    usePretendCleaning((path) => {
      const t = state.tree;
      if (!t) return null;
      let node = -1;
      for (let i = 1; i < t.n && node < 0; i++) if (t.path(i).toLowerCase() === path.toLowerCase()) node = i;
      if (node < 0) return null;
      const e = eligibility(t, node);
      return { group: e.group, why: e.why, title: ownTitle(t, node), bytes: going(t, node).bytes, isDir: t.kind[node] === KIND.dir };
    });
  }
  try {
    cleaningOn = await cleaningAvailable();
  } catch {
    cleaningOn = false;
  }
  byId("removedTab").hidden = !cleaningOn;
  byId("removingBox").hidden = !cleaningOn;
  if (!cleaningOn) return;
  renderFlat();
  renderSide();
  try {
    await emptyOld();
  } catch {
    /* nothing to empty */
  }
}

/** What holding "Delete for good" in the start-up question does (set when it is asked). */
let expireRun: (() => void) | null = null;

/** Above this, or with more than one cleanup at once (a clock that jumped?), ask first. */
const ASK_ABOVE_BYTES = 50 * 1e9;

/** When Rhizome was last open (Unix seconds), as this computer's clock said then. */
const LAST_OPEN = "dc-last-open";
function lastOpen(): number | null {
  try {
    return Number(localStorage.getItem(LAST_OPEN)) || null;
  } catch {
    return null; // storage may be unavailable: not known, so the question is asked
  }
}
function noteOpen(): void {
  try {
    localStorage.setItem(LAST_OPEN, String(Math.floor(Date.now() / 1000)));
  } catch {
    /* ignore */
  }
}

/**
 * When Rhizome opens: delete for good what has been kept for its full time. One small cleanup
 * goes quietly (with a note). Several at once, a lot of space, or a clock that may be wrong
 * (`askFirst`: not open for a week, or the time went backwards) is asked first. While the clock
 * is in doubt and something is still kept, today is not noted as "last open", so the question
 * cannot be skipped by opening Rhizome twice. Cleanups ending within 3 days get a reminder.
 */
async function emptyOld(): Promise<void> {
  const days = settings.retention;
  const last = lastOpen();
  const doubt = askFirst(last, Date.now() / 1000);
  const old = await expiredCleanups(days);
  const list = await listCleanups();
  noteRemoved(list);
  const bytes = old.reduce((a, c) => a + c.bytes, 0);
  const run = async (): Promise<void> => {
    const result = await emptyExpired(days, old.map((c) => c.id));
    noteOpen();
    const freed = result.emptied.reduce((a, [, b]) => a + b, 0);
    const held = old.filter((c) => result.emptied.some(([id]) => id === c.id)).reduce((a, c) => a + c.bytes, 0);
    // Never silent: what could not be deleted stays in the Removed tab, and the person is told.
    const n = result.failed.length;
    const problems = [
      freed < held ? deletedText(held, freed) : "",
      n ? `${counted(n, "old removal")} could not be deleted for good and ${n === 1 ? "is" : "are"} still in the Removed tab: ${result.failed[0][1]}` : "",
    ].filter(Boolean);
    if (problems.length) showError(problems.join(" "));
    if (result.emptied.length && freed >= held) toast(`${deletedText(held, freed)} The time to put it back was over.`);
    spaceChanged();
    if (state.tab === "removed") void renderRemoved();
  };
  if (old.length === 1 && bytes <= ASK_ABOVE_BYTES && !doubt) await run();
  else if (old.length) {
    const dlg = byId<HTMLDialogElement>("expire");
    const day = (secs: number): string => new Date(secs * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
    const one = old.length === 1;
    const text = byId("expireText");
    clear(text);
    text.append(`${counted(old.length, "earlier removal")} (${human(bytes)}) ${one ? "has" : "have"} been kept for ${one ? "its" : "their"} full time. ${one ? "It" : "The first"} was removed on ${day(Math.min(...old.map((c) => c.created)))}. Delete ${one ? "it" : "them"} for good now?`,
      h("br"), h("br"), ...goesLine(list.filter((c) => old.some((o) => o.id === c.id)).flatMap((c) => c.items.filter((i) => i.state === "held"))).childNodes,
      h("br"), h("br"), `This computer's clock says today is ${day(Date.now() / 1000)}.${doubt && last ? ` Rhizome was last open on ${day(last)}.` : ""} If that looks wrong, choose Not now and set the clock first. Until you delete them, you can put things back from the Removed tab.`);
    expireRun = () => { dlg.close(); void run().catch((e) => showError(String(e))); };
    byId("expireLater").onclick = () => { expireRun = null; dlg.close(); };
    dlg.showModal();
    return;
  }
  if (!doubt || !list.some((c) => c.items.some((i) => i.state === "held"))) noteOpen();
  const soon = endingSoon(await listCleanups(), 3); // read again: some may just have been deleted
  if (soon.length) toast(`${human(soon.reduce((a, c) => a + heldBytes(c), 0))} of removed items will be deleted for good within 3 days. Put back anything you need from the Removed tab.`);
}

// ---------- AI assistant (desktop app only) ----------

async function renderAi(): Promise<void> {
  const desktop = isDesktop();
  byId("aiDesktop").hidden = !desktop;
  byId("aiBrowser").hidden = desktop;
  if (!desktop) return;
  try {
    const st = await aiStatus();
    byId<HTMLInputElement>("aiAccess").checked = st.enabled;
    document.querySelectorAll<HTMLInputElement>('input[name="aiScope"]').forEach((r) => { r.checked = r.value === st.scope; });
    const program = st.program || "diskcleaner.exe";
    byId("aiDesktopConfig").textContent = JSON.stringify({ diskcleaner: { command: program, args: ["--mcp"] } }, null, 2);
    byId("aiCodeCmd").textContent = `claude mcp add diskcleaner -- "${program}" --mcp`;
    byId("aiReportNote").textContent = st.report_time
      ? `Latest report: ${new Date(st.report_time * 1000).toLocaleString()}. Kept in ${st.folder}.`
      : "No report yet: scan a drive or folder first.";
    const log = byId("aiLog");
    clear(log);
    if (st.log.length === 0) log.append(h("li", { class: "quiet" }, "Nothing asked yet."));
    for (const e of st.log.slice().reverse()) {
      const what = typeof e.args?.path === "string" ? ` ${e.args.path}` : typeof e.args?.query === "string" ? ` "${e.args.query}"` : "";
      log.append(h("li", {}, h("span", { class: "quiet" }, new Date(e.time * 1000).toLocaleString()), ` ${e.tool.replace(/_/g, " ")}${what}`, e.ok ? "" : " (not answered)"));
    }
  } catch (err) {
    byId("aiReportNote").textContent = String(err);
  }
}

// ---------- duplicates (on request, after a scan) ----------

let dupsCancel: (() => void) | null = null;
let dupsDraw = 0;

/** Why duplicates cannot be looked for now, or "" if they can. */
function dupsAvailable(): string {
  if (state.live?.active) return "Available when the scan is done.";
  if (isDesktop()) return state.live?.finished && state.live.summary?.status !== "cancelled" ? "" : "Scan a folder in this window first; duplicates are checked against the files themselves.";
  // The browser has no files to read: the demo pretends.
  return state.tree ? "" : "Open the demo or scan a folder first.";
}

function startDups(within: number): void {
  const tree = state.tree;
  if (!tree || dupsAvailable()) return;
  stopDups();
  const s: DupState = { ...emptyDups(), status: "running", within };
  state.dups = s;
  const find = state.live?.lt ? (p: string): number => state.live?.lt?.find(p) ?? -1 : pathFinder(tree);
  const on = (e: DupEvent): void => {
    if (state.dups !== s) return;
    applyDupEvent(s, e, find);
    if (e.type === "finished") dupsCancel = null;
    // Redraw at most a few times a second.
    if (!dupsDraw) dupsDraw = window.setTimeout(() => { dupsDraw = 0; renderOverview(true); }, e.type === "finished" ? 0 : 300);
  };
  if (isDesktop()) {
    dupsCancel = () => void cancelDupes();
    findDupes(within >= 0 ? tree.path(within) : null, on).catch((err) => {
      s.status = "failed";
      s.message = String(err);
      renderOverview(true);
    });
  } else {
    const sim = simulateDups(tree, within, on);
    dupsCancel = () => sim.cancel();
  }
  renderOverview(true);
}

function stopDups(): void {
  dupsCancel?.();
  dupsCancel = null;
}

/** Clear what belongs to the previous scan or file. */
function resetScanExtras(): void {
  stopDups();
  picks.clear();
  // Undo puts entries back into the picture they were taken from; a new picture has its own.
  removedNodes.clear();
  pickbar();
  state.dups = emptyDups();
  state.unreadable = [];
  state.unreadableCount = 0;
  byId("unreadTab").hidden = true;
  byId("saveBtn").hidden = true;
  if (state.tab === "unread") setTab("findings");
}

async function saveCurrentScan(): Promise<void> {
  const s = state.live;
  if (!s?.finished) return;
  const name = (s.root.replace(/[\\/:]+/g, " ").trim() || "scan").replace(/\s+/g, "-");
  const day = new Date().toISOString().slice(0, 10);
  try {
    const saved = await saveScan(`diskcleaner-${name}-${day}.json`);
    if (saved) toast(`Saved ${count(saved.entries)} entries (${human(saved.bytes)}). Open it again any time with Open file.`);
  } catch (e) {
    showError(String(e));
  }
}

function setTab(t: Tab): void {
  if (t !== state.tab) stopHold?.();
  state.tab = t;
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => {
    const on = b.dataset.tab === t;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
  });
  byId("tab-findings").hidden = t !== "findings";
  byId("tab-apps").hidden = t !== "apps";
  byId("tab-unread").hidden = t !== "unread";
  byId("tab-removed").hidden = t !== "removed";
  renderSide();
}

function renderSide(): void {
  const tree = state.tree;
  // What was removed can be put back without a scan, for example after Rhizome was closed (D165).
  if (state.tab === "removed" && !state.live?.active) {
    void renderRemoved();
    if (tree && state.selected) renderDrawer();
    return;
  }
  if (!tree) {
    const el = byId(`tab-${state.tab}`);
    clear(el);
    el.append(h("p", { class: "lead" }, "Nothing scanned yet."), h("p", { class: "quiet" }, "Scan a folder first; this list fills when the scan is done."));
    return;
  }
  if (state.live && !state.live.finished) {
    const el = byId(`tab-${state.tab}`);
    clear(el);
    el.append(h("p", { class: "lead" }, "Reading the disk"), h("p", { class: "quiet" }, "Findings and apps appear when the scan is done. Nothing is changed while it runs."));
    return;
  }
  if (state.tab === "findings") {
    renderFindings(byId("tab-findings"), tree, view.pal, state.filter, state.findingsShown, actions, (f) => {
      state.filter = f;
      state.findingsShown = 60;
      renderSide();
    }, () => {
      state.findingsShown += 60;
      renderSide();
    });
  } else if (state.tab === "apps") renderApps(byId("tab-apps"), tree, view.pal, state.owner, actions);
  else renderUnreadable();
  if (state.selected) renderDrawer();
}

// ---------- graph overlays: key, size scale, status, minimap, tooltip, menu ----------

function key(): void {
  const tree = state.tree;
  if (!tree) return;
  const p = view.pal;
  const apps: { name: string; color: string }[] = [];
  if (view.mode === "app") {
    const seen = new Map<number, number>();
    for (const item of state.vis?.items ?? []) {
      if (item.node < 0) continue;
      const o = tree.owner[item.node];
      if (o >= 0 && tree.ownerHere[item.node] === o) seen.set(o, (seen.get(o) ?? 0) + tree.agg[item.node]);
    }
    for (const [o] of [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
      apps.push({ name: tree.owners[o].name, color: tree.owners[o].kind === "windows" ? p.windows : p.apps[o % p.apps.length] });
    }
  }
  renderKey(byId("key"), p, view.mode, CATEGORY_LABELS, apps);
}

/** Two reference dots that say what a size on screen means right now. */
function sizeKey(): void {
  const el = byId("sizekey");
  const tree = state.tree;
  clear(el);
  if (!tree || !state.vis) return;
  const rootBytes = tree.agg[pictureRoot()] || tree.agg[0];
  const upp = view.pixelsPerUnit();
  // Round numbers in the chosen units (1 MB, 10 MB, ... 1 TB).
  const K = getSizeUnits() === "decimal" ? 1000 : 1024;
  const M = K * K;
  const steps = [M, 10 * M, 100 * M, K * M, 10 * K * M, 100 * K * M, K * K * M];
  const fit = steps.filter((b) => {
    const r = radiusFor(b, rootBytes) * upp;
    return r >= 2.5 && r <= 22 && b <= rootBytes;
  });
  for (const b of fit.slice(-2)) {
    const r = radiusFor(b, rootBytes) * upp;
    const i = h("i");
    i.style.width = i.style.height = `${(r * 2).toFixed(1)}px`;
    el.append(h("span", {}, i, human(b).replace(/\.0+ /, " ")));
  }
}

function status(): void {
  const tree = state.tree;
  const vis = state.vis;
  const el = byId("status");
  clear(el);
  if (!tree || !vis) return;
  el.append(`Showing ${count(vis.items.length)} of ${count(tree.n - 1)} entries, ${human(tree.agg[0])} in all`);
  if (vis.truncated) el.append(". ", h("span", { class: "warn" }, "Detail limit reached: raise Detail in Settings to see more."));
  if (!state.replay.running && state.data && !state.live) {
    el.append(" ");
    const b = h("button", { class: "textlink", onclick: replay }, "Replay scan");
    el.append(b);
  }
}

let miniTimer = 0;
function drawMinimap(): void {
  if (miniTimer) return;
  miniTimer = window.setTimeout(() => {
    miniTimer = 0;
    const c = byId<HTMLCanvasElement>("minimap");
    if (!c.hidden) view.drawMinimap(c);
  }, 120);
}

function tip(k: string | null, x: number, y: number): void {
  const el = byId("tip");
  const tree = state.tree;
  const item = k ? state.vis?.byKey.get(k) : undefined;
  if (!tree || !item) {
    el.hidden = true;
    return;
  }
  clear(el);
  if (item.group) {
    el.append(h("b", {}, `${count(item.group.count)} more items`), h("span", { class: "m" }, `${human(item.group.bytes)}. Double-click to show them.`));
  } else {
    const i = item.node;
    const risk = tree.riskOf(i);
    const o = tree.owner[i];
    const bits = [human(tree.agg[i])];
    if (tree.kind[i] === KIND.dir) bits.push(`${count(tree.files[i])} files`);
    if (o >= 0) bits.push(tree.owners[o].name);
    if (risk) bits.push(RISK_LABELS[risk]);
    el.append(h("b", {}, i === 0 ? "This PC" : tree.names[i]), h("span", { class: "m" }, bits.join(", ")));
    if (tree.kind[i] === KIND.dir && tree.childCount[i] > 0) el.append(h("span", { class: "m" }, item.open ? "Double-click to close." : "Double-click or zoom in to open."));
  }
  const rect = byId("stage").getBoundingClientRect();
  el.hidden = false;
  el.style.left = `${Math.min(rect.left + x + 16, window.innerWidth - 380)}px`;
  el.style.top = `${rect.top + y + 16}px`;
}

function contextMenu(k: string, x: number, y: number): void {
  const tree = state.tree;
  const menu = byId("menu");
  if (!tree) return;
  if (settings.view !== "map") {
    const i = Number(k.slice(1));
    if (!(i >= 0 && i < tree.n)) return;
    clear(menu);
    const add = (label: string, run: () => void): void => {
      menu.append(h("button", { attrs: { role: "menuitem" }, onclick: () => { hideMenu(); run(); } }, label));
    };
    add("Show details", () => select(k));
    if (tree.kind[i] === KIND.dir && tree.childCount[i] > 0) add("Open folder", () => goFolder(i));
    add("Show on the map", () => showOnMap(i));
    if (picking.enabled() && !picking.why(i)) add(picks.has(i) ? "Unselect for removing" : "Select for removing", () => { picking.toggle(i); renderFlat(); renderSide(); });
    add("Copy path", () => void navigator.clipboard?.writeText(tree.path(i)));
    const rect = byId("stage").getBoundingClientRect();
    menu.hidden = false;
    menu.style.left = `${Math.min(rect.left + x, window.innerWidth - 200)}px`;
    menu.style.top = `${Math.min(rect.top + y, window.innerHeight - 200)}px`;
    (menu.firstElementChild as HTMLElement | null)?.focus();
    return;
  }
  const item = state.vis?.byKey.get(k);
  if (!item) return;
  clear(menu);
  const add = (label: string, run: () => void): void => {
    menu.append(h("button", { attrs: { role: "menuitem" }, onclick: () => { hideMenu(); run(); } }, label));
  };
  if (item.group) add("Show these items", () => toggle(k));
  else {
    const i = item.node;
    add("Show details", () => select(k));
    if (tree.kind[i] === KIND.dir && tree.childCount[i] > 0) {
      add(item.open ? "Close folder" : "Open folder", () => toggleNode(i));
      if (i !== pictureRoot()) add("Focus here", () => focusOn(i));
    }
    if (picking.enabled() && !picking.why(i)) add(picks.has(i) ? "Unselect for removing" : "Select for removing", () => { picking.toggle(i); renderFlat(); renderSide(); });
    add("Copy path", () => void navigator.clipboard?.writeText(tree.path(i)));
    if (view.isPinned(k)) add("Unpin", () => view.unpin(k));
  }
  const rect = byId("stage").getBoundingClientRect();
  menu.hidden = false;
  menu.style.left = `${Math.min(rect.left + x, window.innerWidth - 200)}px`;
  menu.style.top = `${Math.min(rect.top + y, window.innerHeight - 200)}px`;
  (menu.firstElementChild as HTMLElement | null)?.focus();
}
function hideMenu(): void {
  byId("menu").hidden = true;
}

function showError(message: string): void {
  byId("errorText").textContent = message;
  byId("error").hidden = false;
}
function hideError(): void {
  byId("error").hidden = true;
}
let toastTimer = 0;
function toast(message: string): void {
  const t = byId("toast");
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 6000);
}

// ---------- graphics: automatic step down when frames are slow ----------

function autoQuality(): void {
  if (settings.chosen || frameTimes.length < 60) return;
  const sorted = frameTimes.slice(10).sort((x, y) => x - y);
  frameTimes = [];
  const median = sorted[Math.floor(sorted.length / 2)];
  const order: QualityId[] = ["ultra", "high", "medium", "low"];
  const idx = order.indexOf(matchPreset(settings.quality));
  if (median > 34 && idx >= 0 && idx < order.length - 1) {
    const next = order[idx + 1] as keyof typeof PRESETS;
    settings.quality = { ...PRESETS[next] };
    saveSettings();
    view.setQuality(settings.quality);
    refresh(false);
    toast(`Graphics set to ${PRESET_NAMES[next]} to keep movement smooth. Change it in Settings.`);
  }
}

// ---------- settings dialog ----------

/** Mark the chosen button of a group, for the eye and for screen readers. */
function pressed(selector: string, chosen: (b: HTMLButtonElement) => boolean): void {
  document.querySelectorAll<HTMLButtonElement>(selector).forEach((b) => {
    b.classList.toggle("on", chosen(b));
    b.setAttribute("aria-pressed", String(chosen(b)));
  });
}

function renderSettings(): void {
  const styles = byId("styles");
  clear(styles);
  for (const st of Object.values(STYLES)) {
    const p = paletteOf(st, isDark());
    const sw = h("span", { class: "swatch" });
    sw.style.background = `radial-gradient(circle at 30% 45%, ${p.folder} 0 5px, transparent 6px), radial-gradient(circle at 55% 35%, ${p.risk.probably_safe} 0 3px, transparent 4px), radial-gradient(circle at 70% 65%, ${p.risk.safe} 0 4px, transparent 5px), radial-gradient(circle at 45% 70%, ${p.accent} 0 2px, transparent 3px), ${p.bg}`;
    styles.append(h("button", { class: settings.style === st.id ? "on" : "", attrs: { type: "button", "aria-pressed": String(settings.style === st.id) }, onclick: () => {
      settings.style = st.id;
      settings.chosen = true;
      applyLook();
    } }, sw, h("span", {}, h("b", {}, st.name), h("span", { class: "s" }, st.summary))));
  }
  pressed("#themes button", (b) => b.dataset.theme === settings.theme);
  byId<HTMLInputElement>("lastUsed").checked = settings.lastUsed;
  byId<HTMLInputElement>("keepReport").checked = settings.keepReport;
  pressed("#retention button", (b) => Number(b.dataset.days) === settings.retention);
  void renderAi();
  pressed("#units button", (b) => b.dataset.units === settings.units);
  byId("unitsNote").textContent = `Example: 10,000,000,000 bytes is ${human(1e10)}.`;
  const presets = byId("presets");
  clear(presets);
  const cur = matchPreset(settings.quality);
  for (const id of ["low", "medium", "high", "ultra"] as const) {
    presets.append(h("button", { class: cur === id ? "on" : "", attrs: { type: "button", "aria-pressed": String(cur === id) }, onclick: () => {
      settings.quality = { ...PRESETS[id] };
      settings.chosen = true;
      applyQuality();
    } }, PRESET_NAMES[id]));
  }
  byId("presetNote").textContent = cur === "custom" ? "Custom: your own mix of the options below." : "Pick a preset, or change any option below.";
  const q = settings.quality;
  byId<HTMLInputElement>("q-glow").checked = q.glow;
  byId<HTMLInputElement>("q-blur").checked = q.focusBlur;
  byId<HTMLInputElement>("q-curved").checked = q.curved;
  byId<HTMLInputElement>("q-pulses").checked = q.pulses;
  byId<HTMLSelectElement>("q-motion").value = q.motion;
  byId<HTMLInputElement>("q-budget").value = String(q.budget);
  byId("q-budget-out").textContent = `${count(q.budget)} nodes`;
  byId<HTMLInputElement>("q-labels").value = String(q.labels);
}

function applyLook(): void {
  saveSettings();
  view.setStyle(STYLES[settings.style], isDark());
  document.documentElement.dataset.theme = isDark() ? "dark" : "light";
  renderSettings();
  renderSide();
  key();
  drawMinimap();
}

/** Write every size again in the chosen units. */
function applyUnits(u: SizeUnits): void {
  settings.units = u;
  setSizeUnits(u);
  saveSettings();
  renderSettings();
  renderSide();
  if (state.selected) renderDrawer();
  if (state.live?.active && state.tree) liveReadout(state.live, state.tree);
  if (settings.view === "files") renderList();
  else if (settings.view === "overview") renderOverview(true);
  else if (!state.live?.active || state.live.manual) refresh(false);
  sizeKey();
  status();
}

function applyQuality(): void {
  saveSettings();
  view.setQuality(settings.quality);
  renderSettings();
  refresh(false);
}

function bindSettings(): void {
  const dlg = byId<HTMLDialogElement>("settings");
  byId("settingsBtn").addEventListener("click", () => {
    renderSettings();
    dlg.showModal();
  });
  document.querySelectorAll<HTMLButtonElement>("#units button").forEach((b) => b.addEventListener("click", () => applyUnits((b.dataset.units ?? "windows") as SizeUnits)));
  document.querySelectorAll<HTMLButtonElement>("#themes button").forEach((b) => b.addEventListener("click", () => {
    settings.theme = (b.dataset.theme ?? "dark") as Theme;
    applyLook();
  }));
  const bool = (id: string, k: "glow" | "focusBlur" | "curved" | "pulses"): void => {
    byId<HTMLInputElement>(id).addEventListener("change", (e) => {
      settings.quality = { ...settings.quality, [k]: (e.target as HTMLInputElement).checked };
      settings.chosen = true;
      applyQuality();
    });
  };
  bool("q-glow", "glow");
  bool("q-blur", "focusBlur");
  bool("q-curved", "curved");
  bool("q-pulses", "pulses");
  byId<HTMLSelectElement>("q-motion").addEventListener("change", (e) => {
    settings.quality = { ...settings.quality, motion: (e.target as HTMLSelectElement).value as Quality["motion"] };
    settings.chosen = true;
    applyQuality();
  });
  byId<HTMLInputElement>("q-budget").addEventListener("change", (e) => {
    settings.quality = { ...settings.quality, budget: Number((e.target as HTMLInputElement).value) };
    settings.chosen = true;
    applyQuality();
  });
  byId<HTMLInputElement>("q-labels").addEventListener("change", (e) => {
    settings.quality = { ...settings.quality, labels: Number((e.target as HTMLInputElement).value) };
    settings.chosen = true;
    applyQuality();
  });
  byId("retention").after(h("p", { class: "quiet" }, "A shorter time is only for what you remove from now on. What you already removed is kept as long as you were told."));
  let retentionArmed = 0;
  let retentionArmedAt = 0;
  document.querySelectorAll<HTMLButtonElement>("#retention button").forEach((b) => b.addEventListener("click", () => {
    const days = Number(b.dataset.days) || 30;
    const note = byId("retentionNote");
    const apply = (): void => {
      retentionArmed = 0;
      note.hidden = true;
      settings.retention = days;
      saveSettings();
      renderSettings();
      if (state.tab === "removed") void renderRemoved();
    };
    // The second click confirms only from 0.7 s after the warning appeared: a double-click is
    // one click, and fewer days deletes earlier removals for good (F01, D153).
    if (days >= settings.retention) return apply();
    if (retentionArmed === days) {
      if (performance.now() - retentionArmedAt >= SECOND_CLICK_MS) apply();
      return;
    }
    // Fewer days: removals keep the time they were promised (D159), but one made by an older
    // version has none. Say what is deleted for good the next time Rhizome opens, and ask again.
    void listCleanups().then((list) => {
      // Only what this change makes due: a removal whose time is already over goes either way.
      const due = (c: CleanupInfo, setting: number): boolean => daysLeft(c.created, keptDays(c.keep_days, setting)) === 0;
      const hit = list.filter((c) => c.created > 0 && heldBytes(c) > 0 && due(c, days) && !due(c, settings.retention));
      if (!hit.length) return apply();
      retentionArmed = days;
      retentionArmedAt = performance.now();
      note.textContent = `With ${days} days, ${count(hit.length)} earlier removal${hit.length === 1 ? "" : "s"} (${human(hit.reduce((a, c) => a + heldBytes(c), 0))}) will be deleted for good the next time Rhizome opens. Click ${days} days again to confirm.`;
      note.hidden = false;
      // What was removed could not be read: keep the longer time rather than lower it unseen.
    }).catch((e) => showError(String(e)));
  }));
  byId<HTMLInputElement>("lastUsed").addEventListener("change", (e) => {
    settings.lastUsed = (e.target as HTMLInputElement).checked;
    saveSettings();
  });
  byId<HTMLInputElement>("keepReport").addEventListener("change", (e) => {
    settings.keepReport = (e.target as HTMLInputElement).checked;
    saveSettings();
  });
  byId<HTMLInputElement>("aiAccess").addEventListener("change", (e) => {
    const on = (e.target as HTMLInputElement).checked;
    setAiAccess(on).then(() => renderAi()).catch((err) => showError(String(err)));
  });
  document.querySelectorAll<HTMLInputElement>('input[name="aiScope"]').forEach((r) => r.addEventListener("change", () => {
    if (!r.checked) return;
    const scope = r.value === "everything" ? "everything" : "summary";
    setAiScope(scope).then(() => renderAi()).catch((err) => { showError(String(err)); void renderAi(); });
  }));
  byId("copyReport").addEventListener("click", () => {
    latestReport()
      .then((md) => navigator.clipboard.writeText(md))
      .then(() => toast("Scan report copied. Paste it into your AI chat."))
      .catch((err) => toast(String(err)));
  });
  document.querySelectorAll<HTMLButtonElement>("#aiBox [data-copy]").forEach((b) => b.addEventListener("click", () => {
    void navigator.clipboard.writeText(byId(b.dataset.copy ?? "").textContent ?? "").then(() => toast("Copied."));
  }));
  byId("savePic").addEventListener("click", () => {
    const url = view.snapshot();
    if (!url) return;
    const a = h("a", { attrs: { href: url, download: "disk-graph.png" } });
    a.click();
  });
}

// ---------- search ----------

let searchTimer = 0;
function runSearch(): void {
  const tree = state.tree;
  const q = byId<HTMLInputElement>("q").value;
  const box = byId("hits");
  clear(box);
  state.hitIndex = -1;
  if (!tree || q.trim().length < 2) {
    box.hidden = true;
    return;
  }
  const hits = search(tree, q, 30);
  box.hidden = false;
  // Apps and kinds of your files first (found by name, without AI), then folders and files.
  const extra = searchLibrary(tree, q);
  for (const x of extra) {
    box.append(h("button", { class: "lib", attrs: { role: "option" }, onclick: () => { box.hidden = true; x.open(); } },
      h("span", { class: "title" }, x.title), h("span", { class: "size" }, human(x.bytes)), h("span", { class: "path" }, x.sub)));
  }
  if (hits.length === 0 && extra.length === 0) {
    box.append(h("div", { class: "none" }, "Nothing found"));
    return;
  }
  for (const hit of hits) {
    box.append(h("button", { attrs: { role: "option" }, onclick: () => pick(hit.node) },
      h("span", { class: "title" }, tree.names[hit.node]), h("span", { class: "size" }, human(tree.agg[hit.node])), h("span", { class: "path" }, hit.path)));
  }
}
let libMemo: { tree: Tree; version: number; cards: AppCard[]; groups: Group[] } | null = null;

/** Apps and groups of your own files whose names match `q` (at most 6). */
function searchLibrary(tree: Tree, q: string): { title: string; sub: string; bytes: number; open: () => void }[] {
  if (!libMemo || libMemo.tree !== tree || libMemo.version !== tree.version) libMemo = { tree, version: tree.version, cards: appCards(tree), groups: yourFiles(tree) };
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text: string): boolean => words.every((w) => text.includes(w));
  const out: { title: string; sub: string; bytes: number; open: () => void }[] = [];
  for (const c of libMemo.cards) {
    const o = tree.owners[c.owner];
    if (c.bytes > 0 && hit(`${o.name} ${o.publisher ?? ""} ${o.launcher ?? ""}`.toLowerCase())) out.push({ title: o.name, sub: `App${o.launcher ? `, installed by ${o.launcher}` : ""} · open its page`, bytes: c.bytes, open: () => openLibrary({ owner: c.owner }) });
  }
  for (const g of libMemo.groups) {
    const t = GROUP_TEXT[g.id];
    const kinds = g.kinds.map((k) => k.label).join(" ");
    if (hit(`${t.title} ${t.about} ${kinds}`.toLowerCase())) out.push({ title: `Your ${t.title.toLowerCase()}`, sub: `${count(g.files)} files · ${g.kinds.slice(0, 3).map((k) => k.label.toLowerCase()).join(", ")}`, bytes: g.bytes, open: () => openLibrary({ group: g.id }) });
  }
  return out.sort((a, b) => b.bytes - a.bytes).slice(0, 6);
}

function pick(node: number): void {
  byId("hits").hidden = true;
  reveal(node);
}

// ---------- controls ----------

/** Scanning needs the desktop app (or ?live for the browser checks). */
function bindScan(): void {
  const can = isDesktop() || params.has("live");
  for (const id of ["scanBtn", "emptyScan"]) byId(id).hidden = !can;
  if (!can) {
    byId("emptyOpen").classList.add("primary");
    return;
  }
  byId("scanBtn").addEventListener("click", () => void scanFolder());
  byId("saveBtn").addEventListener("click", () => void saveCurrentScan());
  byId("emptyScan").addEventListener("click", () => void scanFolder());
  byId("stop").addEventListener("click", () => {
    const s = state.live;
    if (s?.active) {
      byId("scanTitle").textContent = "Stopping";
      s.cancel();
    }
  });
  if (isDesktop()) {
    void suggestedFolders().then((list) => {
      const box = byId("suggest");
      clear(box);
      for (const sug of list) box.append(h("button", { title: sug.path, onclick: () => void scanFolder(sug.path) }, `Scan ${sug.label}`));
      box.hidden = list.length === 0;
    }).catch(() => undefined);
  }
}

function bind(): void {
  const file = byId<HTMLInputElement>("file");
  const openFile = (): void => file.click();
  byId("open").addEventListener("click", openFile);
  byId("emptyOpen").addEventListener("click", openFile);
  byId("emptyRemovedBtn").addEventListener("click", openRemovedTab);
  // How view files are made is for people who use the command line, not for the app's start screen.
  byId("emptyHint").hidden = isDesktop();
  file.addEventListener("change", () => {
    const f = file.files?.[0];
    if (f) load({ type: "file", file: f });
    file.value = "";
  });
  const demo = (): void => load({ type: "demo", size: 150_000 });
  byId("demo").addEventListener("click", demo);
  byId("emptyDemo").addEventListener("click", demo);
  byId("errorClose").addEventListener("click", hideError);
  byId("pause").addEventListener("click", () => {
    state.replay.paused = !state.replay.paused;
    byId("pause").textContent = state.replay.paused ? "Resume" : "Pause";
  });
  byId("skip").addEventListener("click", finishReplay);
  byId("panelToggle").addEventListener("click", () => openSide("findings"));
  byId("sideClose").addEventListener("click", closeSide);
  // The More menu closes after a choice, and when clicking anywhere else.
  const more = byId("moreMenu") as HTMLDetailsElement;
  more.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { more.open = false; }));
  document.addEventListener("click", (e) => {
    if (more.open && !more.contains(e.target as Node)) more.open = false;
  });
  more.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !more.open) return;
    e.stopPropagation();
    more.open = false;
    more.querySelector("summary")?.focus();
  });
  document.querySelectorAll<HTMLButtonElement>("#viewSeg button").forEach((b) =>
    b.addEventListener("click", () => {
      // Library, on an app's page: back to the whole Library.
      if (b.dataset.view === "apps" && settings.view === "apps") openLibrary({ section: "all" });
      else setViewMode((b.dataset.view ?? "files") as ViewMode);
    }));
  byId("selClear").addEventListener("click", () => {
    if (state.selected) select(null);
    else if (state.focusRoot !== null) focusOn(null);
  });
  byId("selAll").addEventListener("click", () => focusOn(null));
  if (window.innerWidth < 900) app.classList.add("no-side");

  document.querySelectorAll<HTMLButtonElement>("#controls .seg button").forEach((b) =>
    b.addEventListener("click", () => {
      view.setMode((b.dataset.mode ?? "risk") as ColorMode);
      pressed("#controls .seg button", (x) => x === b);
      key();
      if (state.selected) renderDrawer();
      renderFlat();
      drawMinimap();
    }));
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.addEventListener("click", () => {
    // Picking a list closes the details drawer that covers it.
    if (state.selected) select(null);
    setTab((b.dataset.tab ?? "findings") as Tab);
  }));

  const mini = byId<HTMLCanvasElement>("minimap");
  mini.addEventListener("click", (e) => {
    const r = mini.getBoundingClientRect();
    userMoved = true;
    view.minimapGo(e.clientX - r.left, e.clientY - r.top);
  });

  const q = byId<HTMLInputElement>("q");
  q.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(runSearch, 160);
  });
  q.addEventListener("keydown", (e) => {
    const items = [...byId("hits").querySelectorAll<HTMLButtonElement>("button")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length === 0) return;
      state.hitIndex = (state.hitIndex + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
      items.forEach((it, i) => it.classList.toggle("on", i === state.hitIndex));
    } else if (e.key === "Enter") {
      (items[Math.max(0, state.hitIndex)] ?? null)?.click();
    } else if (e.key === "Escape") {
      q.value = "";
      byId("hits").hidden = true;
      q.blur();
    }
  });
  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest(".search")) byId("hits").hidden = true;
    if (!t.closest("#menu")) hideMenu();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).closest("input, textarea, select, dialog")) return;
    if (e.key === "/") {
      e.preventDefault();
      q.focus();
    } else if (e.key === "Escape") {
      hideMenu();
      if (sideCloses()) closeSide();
      else if (state.selected) select(null);
      else if (state.focusRoot !== null && settings.view === "map") focusOn(null);
      else if (state.owner >= 0) actions.focusOwner(-1);
      else app.classList.remove("cine");
    } else if (settings.view === "files" && (e.key === "Backspace" || (e.altKey && e.key === "ArrowUp"))) {
      if ((e.target as HTMLElement).closest("#explorer")) return;
      e.preventDefault();
      const tree = state.tree;
      const f = curFolder();
      if (tree && f > 0) goFolder(tree.parent[f], f);
    } else if ((e.key === "f" || e.key === "F") && settings.view === "map") view.fit();
    // Only on the map: anywhere else one stray key hid the whole top bar.
    else if ((e.key === "h" || e.key === "H") && settings.view === "map") app.classList.toggle("cine");
    else if (e.key === " " && state.replay.running) {
      e.preventDefault();
      byId("pause").click();
    } else if (e.key === "Enter") {
      if ((e.target as HTMLElement).closest("#explorer, button, a, summary")) return;
      const s = selectedNode();
      if (s !== null && state.tree?.kind[s] === KIND.dir) focusOn(s);
    }
  });

  let depth = 0;
  window.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    depth++;
    byId("drop").hidden = false;
  });
  window.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) byId("drop").hidden = true;
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    byId("drop").hidden = true;
    const f = e.dataTransfer?.files?.[0];
    if (f) load({ type: "file", file: f });
  });

  const moved = (): void => {
    userMoved = true;
    view.freeze(true);
  };
  byId("graph").addEventListener("wheel", moved, { passive: true });
  byId("graph").addEventListener("mousedown", moved);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (settings.theme === "system") applyLook();
  });
}

bind();
bindSettings();
bindScan();
applyViewMode();
bindRemoving();
void setupCleaning().then(() => setupMoving());
document.documentElement.dataset.theme = isDark() ? "dark" : "light";
// Labels are drawn on a canvas: redraw once the fonts have arrived.
void document.fonts?.ready.then(() => view.relook());
if (params.has("demo")) load({ type: "demo", size: Number(params.get("demo")) || 150_000 });

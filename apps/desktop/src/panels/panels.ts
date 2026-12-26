// Side column (findings, apps), the details drawer, and the key. Text-only DOM, no HTML strings.

import { biggestPlace, gamesOf, launcherOf } from "../core/apps";
import { askText, canDelete, explain } from "../core/explain";
import { ago } from "../core/inventory";
import { viewKind } from "../core/view";
import { FLAG, KIND, type Mark, type RiskId } from "../core/format";
import type { Tree } from "../core/tree";
import { count, counted, date, human } from "../core/util";
import { groupLook, lookOf, SHAPE_NAMES, type ColorMode, type Look, type Shape } from "../graph/encode";
import { mix, type Palette } from "../graph/style";
import { clear, dateOr, h } from "./dom";
import { pickBox, type PickHandlers } from "./explorer";
import { shapeIcon } from "./icons";

export interface PanelActions {
  reveal(node: number): void;
  toggle(node: number): void;
  focusHere(node: number): void;
  /** Switch to the map and show this entry there (a folder becomes the centre). */
  showOnMap?(node: number): void;
  /** Is the map the current view? */
  inMap?(): boolean;
  showMore(parent: number): void;
  unpin(node: number): void;
  isPinned(node: number): boolean;
  isOpen(node: number): boolean;
  focusOwner(owner: number): void;
  close(): void;
  /** Picking for removing (only when removing is available). */
  pick?: PickHandlers;
  /** An app's icon as a picture address, when it is ready (desktop app only). */
  appIcon?(owner: number): string | undefined;
  /** Every detail (on), or the simple facts first (off; the default). */
  detailsOn?(): boolean;
  setDetails?(on: boolean): void;
  /** Open the preview window at this file (videos, pictures, music, PDFs, text; D143). */
  preview?(i: number): void;
  /** "Now" for "used 3 days ago" (a saved scan is judged as of when it was made). */
  now?(): number;
}


export type FindingFilter = "offered" | "shown" | "refused";

export const CATEGORY_LABELS = ["Video", "Pictures", "Audio", "Archives", "Code", "Documents", "Game files", "Installers", "Programs", "Temporary", "Other"];
/** The same three words on every screen (D152): Files, Free up space, the map key, app pages, the review. */
export const RISK_LABELS: Record<RiskId, string> = { safe: "Can go", probably_safe: "Look first", dont_touch: "Leave it" };

/** The look a mark gives (for icons next to findings). */
function markLook(m: Mark, p: Palette): Look {
  const shape: Shape = m.risk === "safe" ? "safe" : m.risk === "probably_safe" ? "probably" : "dont";
  if (shape === "safe") return { shape, color: p.risk.safe, ringColor: mix(p.risk.safe, p.text, 0.35), ringSize: 0.16, gapColor: p.bg, gapSize: 0, labelWeight: 600, labelColor: p.text };
  if (shape === "probably") return { shape, color: p.folder, ringColor: p.risk.probably_safe, ringSize: 0.3, gapColor: p.panel, gapSize: 0.14, labelWeight: 600, labelColor: p.text };
  return { shape, color: p.risk.dont_touch, ringColor: p.risk.dont_touch, ringSize: 0.3, gapColor: p.panel, gapSize: 0.2, labelWeight: 600, labelColor: p.text };
}

function share(f: number): string {
  if (f <= 0) return "0%";
  if (f < 0.0001) return "under 0.01%";
  return `${(f * 100).toFixed(f < 0.01 ? 2 : 1)}%`;
}

function evidenceList(m: Mark): HTMLElement | null {
  if (m.evidence.length === 0) return null;
  const max = Math.max(100, m.evidence.reduce((a, e) => a + e.points, 0));
  const ul = h("ul", { class: "evidence" });
  for (const e of m.evidence) {
    const bar = h("span", { class: "pts-bar" });
    bar.style.width = `${Math.max(4, (e.points / max) * 100)}%`;
    ul.append(h("li", {}, h("span", { class: "pts" }, `+${e.points}`, bar), h("span", { class: "why" }, e.text)));
  }
  return ul;
}

/** Findings as rows: shape, title, size; the path underneath. */
export function renderFindings(el: HTMLElement, tree: Tree, p: Palette, filter: FindingFilter, shown: number, act: PanelActions, setFilter: (f: FindingFilter) => void, more: () => void): void {
  clear(el);
  if (tree.marks.length === 0) {
    el.append(
      h("p", { class: "lead" }, "This file has no findings."),
      h("p", { class: "quiet" }, "Findings come from the cleanup rules and the leftover check. Make the view file on Windows with your apps snapshot:"),
      h("code", { class: "cmd" }, "dc view-data scan.json --apps apps.json --out view.json"),
    );
    return;
  }
  const all = tree.marks.map((m, idx) => ({ m, idx }));
  const groups: Record<FindingFilter, { m: Mark; idx: number }[]> = {
    offered: all.filter((x) => x.m.offered),
    shown: all.filter((x) => !x.m.offered && x.m.source !== "refused"),
    refused: all.filter((x) => x.m.source === "refused"),
  };
  const sum = (l: { m: Mark }[]): number => l.reduce((a, x) => a + x.m.bytes, 0);
  const tabs = h("div", { class: "subtabs", attrs: { role: "tablist" } });
  for (const [f, label] of [["offered", "Offered"], ["shown", "Not offered"], ["refused", "Kept"]] as [FindingFilter, string][]) {
    const l = groups[f];
    tabs.append(h("button", { class: filter === f ? "on" : "", onclick: () => setFilter(f), attrs: { role: "tab", "aria-selected": String(filter === f) } },
      h("span", { class: "t" }, label), h("span", { class: "n" }, f === "refused" ? counted(l.length, "place") : `${human(sum(l))} in ${count(l.length)}`)));
  }
  el.append(tabs);
  el.append(h("p", { class: "quiet" },
    filter === "offered" ? "Things apps make again by themselves, with the reasons. Nothing is removed until you tick it and confirm, and you can put it back." :
      filter === "shown" ? "Found, but not offered: the reasons are weak, or it may hold your files or installed games." :
        "Looked like clutter, but kept: what it is, what is inside it or where it really is makes it unsafe."));
  const list = groups[filter].slice().sort((a, b) => b.m.bytes - a.m.bytes || a.idx - b.idx);
  if (list.length === 0) {
    el.append(h("p", { class: "quiet" }, "Nothing here."));
    return;
  }
  const ol = h("ol", { class: "rows" });
  for (const { m } of list.slice(0, shown)) {
    const box = m.source === "refused" ? null : pickBox(act.pick, m.node, m.title);
    ol.append(h("li", { class: box ? "pickable" : "" }, box, h("button", { class: "row", onclick: () => act.reveal(m.node), attrs: { "data-node": String(m.node) } },
      shapeIcon(markLook(m, p), 14),
      h("span", { class: "title" }, m.title),
      h("span", { class: "size" }, m.source === "refused" ? "" : human(m.bytes)),
      h("span", { class: "path" }, tree.path(m.node)),
    )));
  }
  el.append(ol);
  if (list.length > shown) el.append(h("button", { class: "more", onclick: more }, `Show ${count(Math.min(60, list.length - shown))} more`));
}

/** The details drawer for one entry (or a "more items" group). */
export function renderDetails(el: HTMLElement, tree: Tree, p: Palette, mode: ColorMode, rootNode: number, node: number | null, group: { parent: number; count: number; bytes: number } | null, act: PanelActions): void {
  clear(el);
  const close = h("button", { class: "close", onclick: () => act.close(), title: "Close (Esc)", attrs: { "aria-label": "Close details" } }, "×");
  if (group) {
    el.append(
      h("header", { class: "d-head" }, shapeIcon(groupLook(p), 22), h("div", {}, h("h2", {}, `${count(group.count)} more items`), h("div", { class: "path" }, tree.path(group.parent))), close),
      h("div", { class: "big" }, human(group.bytes)),
      h("p", { class: "quiet" }, "Each is too small to get its own node at this level of detail. Zoom in on the folder, or show them all here."),
      h("div", { class: "actions" }, h("button", { class: "primary", onclick: () => act.showMore(group.parent) }, "Show them")),
    );
    return;
  }
  if (node === null) return;
  const i = node;
  const isDir = tree.kind[i] === KIND.dir;
  const look = lookOf(tree, i, act.isOpen(i), i === rootNode, mode, p);
  const name = i === 0 ? "This PC" : tree.names[i].replace(/[\\/]+$/, "") || tree.names[i];
  const crumbs = h("nav", { class: "crumbs", attrs: { "aria-label": "Folders above" } });
  for (const a of tree.ancestors(i)) {
    if (a === 0) continue;
    crumbs.append(h("button", { onclick: () => act.reveal(a) }, tree.names[a].replace(/[\\/]+$/, "") || tree.names[a]));
  }
  el.append(h("header", { class: "d-head" }, shapeIcon(look, 22), h("div", {}, h("h2", {}, name), crumbs), close));

  const detailed = act.detailsOn?.() ?? true;
  const owner = tree.owner[i];
  const mi = tree.mark[i];
  const x = i !== 0 && i !== rootNode ? explain(tree, i) : null;
  el.append(h("div", { class: "big" }, human(tree.agg[i])),
    // Why File Explorer can show another number (F18): one line, where the number is.
    h("p", { class: "quiet sizewhy" }, "Space it takes on the disk. File Explorer may show another size: compressed files take less, and a file with two names counts once here."));

  // The simple facts first: where, when last used, what it is, and whether it can go.
  const now = act.now?.() ?? Date.now() / 1000;
  const used = owner >= 0 ? tree.owners[owner].last_used : undefined;
  const simple = h("dl", { class: "simple" },
    h("dt", {}, "Where"), h("dd", { class: "path" }, i === 0 ? `${tree.childCount[0]} scanned location(s)` : tree.path(i)),
    used ? h("dt", {}, "Last used") : h("dt", {}, isDir ? "Last changed" : "Changed"),
    used ? h("dd", {}, `${ago(used, now)} (${tree.owners[owner].name})`) : h("dd", {}, dateOr(isDir ? tree.newest[i] : tree.mtime[i], ago(isDir ? tree.newest[i] : tree.mtime[i], now))),
    owner >= 0 ? h("dt", {}, "Belongs to") : null, owner >= 0 ? h("dd", {}, tree.owners[owner].name) : null,
    x ? h("dt", {}, "What it is") : null, x ? h("dd", {}, x.what) : null);
  el.append(simple);
  if (i !== 0 && i !== rootNode) {
    const m = mi >= 0 ? tree.marks[mi] : null;
    const ans = canDelete(m?.risk ?? null, Boolean(m?.offered));
    el.append(h("section", { class: `candelete c-${ans.tone}`, attrs: { "aria-label": "Can I delete it?" } },
      h("b", {}, "Can I delete it?"), h("p", {}, ans.text),
      x?.how ? h("p", { class: "quiet" }, `To free the space: ${x.how}`) : null));
  }
  const actionsEl = detailActions(tree, i, isDir, rootNode, act);
  el.append(actionsEl);

  // Everything else, one switch away.
  const sw = h("input", { attrs: { type: "checkbox", role: "switch" } });
  sw.checked = detailed;
  sw.addEventListener("change", () => act.setDetails?.(sw.checked));
  if (act.setDetails) el.append(h("label", { class: "detail-switch" }, sw, h("span", {}, "Show details"), h("span", { class: "quiet" }, "share, kind, notes, rules and evidence")));
  if (!detailed) return;

  const total = tree.agg[0] || 1;
  const bar = h("div", { class: "share" }, h("span", {}));
  (bar.firstElementChild as HTMLElement).style.width = `${Math.max(0.5, (tree.agg[i] / total) * 100)}%`;
  el.append(bar, h("div", { class: "quiet" }, `${share(tree.agg[i] / total)} of everything scanned`));

  const f = tree.flags[i];
  const notes = [
    f & FLAG.link ? "a link or junction; never followed" : "",
    f & FLAG.cloud ? "a cloud placeholder; not stored on this disk" : "",
    f & FLAG.hardlink ? "has more than one name (hard link)" : "",
    f & FLAG.notCounted ? "a second name of a hard link; counted once" : "",
    f & FLAG.system ? "marked as a system file" : "",
    f & FLAG.hidden ? "hidden" : "",
    f & FLAG.compressed ? "compressed by Windows" : "",
  ].filter(Boolean);
  const facts = h("dl", { class: "facts" },
    h("dt", {}, "Path"), h("dd", { class: "path" }, i === 0 ? `${tree.childCount[0]} scanned location(s)` : tree.path(i)),
    h("dt", {}, "Kind"), h("dd", {}, SHAPE_NAMES[look.shape].split(" (")[0] + (!isDir && tree.cat[i] >= 0 ? `, ${CATEGORY_LABELS[tree.cat[i]]?.toLowerCase() ?? "other"}` : "")),
    isDir ? h("dt", {}, "Inside") : null, isDir ? h("dd", {}, `${count(tree.files[i])} files in ${count(tree.childCount[i])} items`) : null,
    h("dt", {}, isDir ? "Newest change" : "Changed"), h("dd", {}, dateOr(isDir ? tree.newest[i] : tree.mtime[i], date(isDir ? tree.newest[i] : tree.mtime[i]))),
    h("dt", {}, "Belongs to"), h("dd", {}, owner >= 0 ? `${tree.owners[owner].name}${tree.owners[owner].publisher ? `, ${tree.owners[owner].publisher}` : ""}` : "No app claims it"),
    notes.length ? h("dt", {}, "Notes") : null, notes.length ? h("dd", {}, notes.join("; ")) : null,
  );
  el.append(facts);

  // What is this? What it is for, what deleting it does, and the right way to free the space.
  if (x) {
    const box = h("section", { class: `whatis from-${x.from}`, attrs: { "aria-label": "What is this?" } },
      h("h3", {}, "What is this?"),
      h("p", {}, x.what),
      h("h4", {}, "If you delete it"),
      h("p", {}, x.ifDeleted));
    if (x.how) box.append(h("h4", {}, "To free the space"), h("p", {}, x.how));
    if (x.clues?.length) {
      box.append(h("h4", {}, "Clues"), h("ul", {}, ...x.clues.map((c) => h("li", {}, c))));
      const ask = h("button", { title: "Copies a question with these clues (your user folder's name hidden) to paste into your AI" }, "Copy a question for my AI");
      ask.addEventListener("click", () => {
        void navigator.clipboard?.writeText(askText(tree, i)).then(() => (ask.textContent = "Copied: paste it into your AI"), () => (ask.textContent = "Could not copy"));
      });
      box.append(h("div", { class: "actions" }, ask));
    }
    el.append(box);
  }

  // Launchers and the games they installed: the link both ways, each a button to its folder.
  if (owner >= 0) {
    const links: HTMLElement[] = [];
    const linkTo = (o: number): HTMLElement => {
      const place = biggestPlace(tree, o);
      const label = `${tree.owners[o].name}${place >= 0 ? ` (${human(tree.agg[place])}, ${tree.path(place)})` : ", nothing of it in this scan"}`;
      return place >= 0 ? h("button", { class: "linkish", onclick: () => act.reveal(place) }, label) : h("span", {}, label);
    };
    const games = gamesOf(tree, owner);
    if (games.length) links.push(h("div", {}, h("b", {}, `Games ${tree.owners[owner].name} installed`), ...games.map((g) => h("div", {}, linkTo(g)))));
    const l = launcherOf(tree, owner);
    if (l >= 0) links.push(h("div", {}, h("b", {}, "Installed with"), h("div", {}, linkTo(l))));
    else if (tree.owners[owner].launcher) links.push(h("div", {}, h("b", {}, "Installed with"), h("div", {}, tree.owners[owner].launcher ?? "")));
    if (links.length) {
      el.append(h("section", { class: "linked" }, ...links,
        h("p", { class: "quiet" }, games.length ? "The games live in their own folders. Uninstall a game from the launcher, and only remove the launcher after its games." : "Uninstall or move it from the launcher, so the launcher's records stay right.")));
    }
  }

  // What the checks say: its own mark, or the riskier one from a folder above.
  if (mi >= 0) {
    const m = tree.marks[mi];
    const here = tree.markHere[i] === mi;
    el.append(h("section", { class: `verdict v-${m.risk}` },
      h("div", { class: "v-top" }, shapeIcon(markLook(m, p), 16), h("b", {}, RISK_LABELS[m.risk]), m.confidence ? h("span", { class: "quiet" }, `${m.confidence} confidence`) : null),
      h("div", { class: "v-title" }, m.title),
      here ? null : h("div", { class: "quiet" }, "Because it is inside ", h("button", { class: "linkish", onclick: () => act.reveal(m.node) }, tree.path(m.node))),
      evidenceList(m),
      m.detail ? h("p", { class: "quiet" }, m.detail) : null,
      h("p", { class: "v-note" }, m.offered ? "It can go. Look at it before you remove it." : m.source === "refused" ? "Kept: never offered for removing." : "Not offered: Rhizome shows it, but never offers to remove it."),
    ));
  } else if (i !== rootNode && i !== 0) {
    el.append(h("section", { class: "verdict v-none" }, h("div", { class: "v-top" }, h("b", {}, "Not checked")), h("p", { class: "quiet" }, "No rule or leftover check says anything about this. Unknown means hands off.")));
  }


  if (isDir && tree.childCount[i] > 0) {
    const { top } = tree.topChildren(i, 12);
    const max = Math.max(1, tree.agg[top[0]] ?? 1);
    const ol = h("ol", { class: "rows inside" });
    for (const c of top) {
      const b = h("span", { class: "minibar" });
      b.style.width = `${Math.max(1, (tree.agg[c] / max) * 100)}%`;
      ol.append(h("li", {}, h("button", { class: "row", onclick: () => act.reveal(c) },
        shapeIcon(lookOf(tree, c, false, false, mode, p), 12),
        h("span", { class: "title" }, tree.names[c]),
        h("span", { class: "size" }, human(tree.agg[c])),
        b)));
    }
    el.append(h("h3", {}, "Biggest inside"), ol);
  }
}

/** The buttons under an entry's details. */
function detailActions(tree: Tree, i: number, isDir: boolean, rootNode: number, act: PanelActions): HTMLElement {
  const actions = h("div", { class: "actions" });
  const inMap = act.inMap?.() ?? true;
  if (isDir && tree.childCount[i] > 0) {
    actions.append(h("button", { class: "primary", onclick: () => act.toggle(i) }, act.isOpen(i) ? "Close folder" : "Open folder"));
    // On the map, a folder can become the centre. In the lists the same button opens the map there.
    if (inMap && i !== rootNode) actions.append(h("button", { onclick: () => act.focusHere(i) }, "Focus here"));
  }
  const vk = !isDir ? viewKind(tree.names[i]) : null;
  if (vk && act.preview) actions.append(h("button", { class: "primary", onclick: () => act.preview?.(i) }, vk === "video" || vk === "music" ? "Play" : "View"));
  if (!inMap && act.showOnMap && i !== 0) actions.append(h("button", { onclick: () => act.showOnMap?.(i), title: isDir ? "Open the map with this folder in the middle" : "Open the map at this file" }, "Show on map"));
  if (act.isPinned(i)) actions.append(h("button", { onclick: () => act.unpin(i) }, "Unpin"));
  const copy = h("button", {}, "Copy path");
  copy.addEventListener("click", () => {
    void navigator.clipboard?.writeText(tree.path(i)).then(() => (copy.textContent = "Copied"), () => (copy.textContent = "Could not copy"));
  });
  actions.append(copy);
  return actions;
}

/** Space per app; a folder counts once for the app that owns it. */
export function appTotals(tree: Tree): { owner: number; bytes: number; folders: number[] }[] {
  const per = new Map<number, { bytes: number; folders: number[] }>();
  for (let i = 0; i < tree.n; i++) {
    const o = tree.ownerHere[i];
    if (o < 0) continue;
    const above = tree.parent[i] >= 0 ? tree.owner[tree.parent[i]] : -1;
    if (above === o) continue;
    const e = per.get(o) ?? { bytes: 0, folders: [] };
    e.bytes += tree.agg[i];
    e.folders.push(i);
    per.set(o, e);
  }
  return [...per.entries()].map(([owner, v]) => ({ owner, ...v, folders: v.folders.sort((a, b) => tree.agg[b] - tree.agg[a]) })).sort((a, b) => b.bytes - a.bytes);
}

/** What kind of place a folder is, in words (where an app keeps things). */
export function placeKind(path: string): string {
  const k = path.toLowerCase().replace(/\//g, "\\");
  if (/^[a-z]:\\[^\\]+$/.test(k)) return "Top of the drive";
  if (/\\program files( \(x86\))?\\/.test(k)) return "Program files";
  if (/\\appdata\\(local|roaming|locallow)\\/.test(k)) return k.includes("\\appdata\\local\\temp\\") ? "Temporary files" : "App data";
  if (/^[a-z]:\\programdata\\/.test(k)) return "Shared app data";
  if (/\\(documents\\my games|saved games)\\/.test(k)) return "Game saves";
  if (/\\documents\\/.test(k)) return "Documents";
  return "Elsewhere";
}

/** An app's own icon when it is loaded, otherwise `fallback`. */
function appBadge(url: string | undefined, fallback: HTMLElement | SVGElement): HTMLElement | SVGElement {
  if (!url) return fallback;
  const img = h("img", { class: "appicon", attrs: { src: url, alt: "", width: "16", height: "16", draggable: "false" } });
  return img;
}

export function renderApps(el: HTMLElement, tree: Tree, p: Palette, focused: number, act: PanelActions): void {
  clear(el);
  const totals = appTotals(tree);
  if (totals.length === 0) {
    el.append(h("p", { class: "lead" }, "No app information in this file."), h("p", { class: "quiet" }, "Make the view file with --apps to see which app owns what."));
    return;
  }
  el.append(h("p", { class: "quiet" }, "Space taken by each app's folders. Pick one to see every place it keeps things and light up only those."));
  if (focused >= 0) el.append(h("button", { class: "more", onclick: () => act.focusOwner(-1) }, "Show every app"));
  const max = Math.max(1, totals[0].bytes);
  const ol = h("ol", { class: "rows" });
  for (const t of totals) {
    const o = tree.owners[t.owner];
    const color = o.kind === "windows" ? p.windows : p.apps[t.owner % p.apps.length];
    const b = h("span", { class: "minibar" });
    b.style.width = `${Math.max(1, (t.bytes / max) * 100)}%`;
    b.style.background = color;
    ol.append(h("li", { class: focused === t.owner ? "on" : "" }, h("button", { class: "row", attrs: { "aria-expanded": String(focused === t.owner) }, onclick: () => act.focusOwner(focused === t.owner ? -1 : t.owner) },
      appBadge(act.appIcon?.(t.owner), shapeIcon({ color, ringColor: mix(color, p.text, 0.35), ringSize: 0.16, gapColor: p.bg, gapSize: 0 }, 12)),
      h("span", { class: "title" }, o.name),
      h("span", { class: "size" }, human(t.bytes)),
      h("span", { class: "path" }, t.folders.length > 1 ? `${count(t.folders.length)} places: ${[...new Set(t.folders.map((f) => placeKind(tree.path(f)).toLowerCase()))].join(", ")}` : tree.path(t.folders[0])),
      b)));
    // The picked app: every place it keeps things, so traces outside its own folder are easy to see.
    if (focused === t.owner) {
      const places = h("ul", { class: "places", attrs: { "aria-label": `Where ${o.name} keeps things` } });
      for (const f of t.folders.slice(0, 60)) {
        places.append(h("li", {}, h("button", { class: "place", title: tree.path(f), onclick: () => act.reveal(f) },
          h("span", { class: "kind" }, placeKind(tree.path(f))),
          h("span", { class: "size" }, human(tree.agg[f])),
          h("span", { class: "path" }, tree.path(f)))));
      }
      if (t.folders.length > 60) places.append(h("li", { class: "quiet" }, `and ${count(t.folders.length - 60)} more`));
      ol.append(h("li", { class: "places-wrap" }, h("p", { class: "quiet" }, `Where ${o.name} keeps things`), places));
    }
  }
  el.append(ol);
  // Installed apps with nothing in this scan (their folders are on another drive, or not
  // scanned): listed so nothing installed is missing, with Windows' own size estimate.
  const found = new Set(totals.map((t) => t.owner));
  const rest = tree.owners
    .map((o, i) => ({ o, i }))
    .filter(({ o, i }) => o.kind === "app" && !found.has(i))
    .sort((a, b) => (b.o.stated_bytes ?? 0) - (a.o.stated_bytes ?? 0) || a.o.name.localeCompare(b.o.name));
  if (rest.length) {
    const more = h("details", { class: "apps-rest" },
      h("summary", {}, `${count(rest.length)} more installed apps with nothing in this scan`),
      h("p", { class: "quiet" }, "Their folders are on a drive or in a folder that was not scanned. Sizes are Windows' own estimate."));
    const ul = h("ol", { class: "rows" });
    for (const { o, i } of rest) {
      ul.append(h("li", {}, h("div", { class: "row static" },
        appBadge(act.appIcon?.(i), h("span", { class: "appicon none" })),
        h("span", { class: "title" }, o.name),
        h("span", { class: "size" }, o.stated_bytes ? `~${human(o.stated_bytes)}` : ""),
        h("span", { class: "path" }, o.folder ?? "no folder recorded"))));
    }
    more.append(ul);
    el.append(more);
  }
}

/** The key: what each shape means, drawn with the real rules. */
export function renderKey(el: HTMLElement, p: Palette, mode: ColorMode, cats: string[], appNames: { name: string; color: string }[]): void {
  clear(el);
  const item = (look: Pick<Look, "color" | "ringColor" | "ringSize" | "gapColor" | "gapSize">, label: string): HTMLElement => h("span", { class: "k" }, shapeIcon(look, 12), label);
  const folder = { color: p.folder, ringColor: mix(p.folder, p.text, 0.35), ringSize: 0.16, gapColor: p.bg, gapSize: 0 };
  if (mode === "risk") {
    el.append(
      item({ color: p.risk.safe, ringColor: mix(p.risk.safe, p.text, 0.35), ringSize: 0.16, gapColor: p.bg, gapSize: 0 }, RISK_LABELS.safe),
      item({ color: p.folder, ringColor: p.risk.probably_safe, ringSize: 0.3, gapColor: p.bg, gapSize: 0.14 }, RISK_LABELS.probably_safe),
      item({ color: p.risk.dont_touch, ringColor: p.risk.dont_touch, ringSize: 0.3, gapColor: p.bg, gapSize: 0.2 }, RISK_LABELS.dont_touch),
      item(folder, "Folder"),
      item({ color: p.bg, ringColor: p.folder, ringSize: 0.22, gapColor: p.bg, gapSize: 0 }, "Open folder"),
      item({ color: p.file, ringColor: p.file, ringSize: 0, gapColor: p.bg, gapSize: 0 }, "File"),
      item(groupLook(p), "More items"),
    );
  } else if (mode === "app") {
    for (const a of appNames) el.append(item({ color: a.color, ringColor: a.color, ringSize: 0, gapColor: p.bg, gapSize: 0 }, a.name));
    el.append(item({ color: p.noOwner, ringColor: p.noOwner, ringSize: 0, gapColor: p.bg, gapSize: 0 }, "No app"));
  } else {
    cats.forEach((c, i) => el.append(item({ color: p.cats[i], ringColor: p.cats[i], ringSize: 0, gapColor: p.bg, gapSize: 0 }, c)));
  }
}

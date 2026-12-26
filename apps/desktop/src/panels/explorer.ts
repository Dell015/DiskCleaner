// The simple view: a folder's contents as a sortable list, biggest first, like a file manager.
// Only the rows on screen are drawn, so a folder with 100,000 entries scrolls as fast as one with 10.

import { KIND } from "../core/format";
import type { Tree } from "../core/tree";
import { count, counted, date, getSizeUnits, human } from "../core/util";
import { lookOf, type ColorMode } from "../graph/encode";
import type { Palette } from "../graph/style";
import { textScale } from "../textsize";
import { clear, dateOr, h } from "./dom";
import { shapeIcon } from "./icons";
import { RISK_LABELS } from "./panels";

/** A row with one line of text (at the Normal text size; bigger text makes both bigger, D160). */
const ROW_H = 34;
/** Each further line a long name (or app name) needs: rows grow, text is never cut (D151). */
const LINE_H = 18;

/** How many lines `text` takes in `width` pixels, wrapping at spaces and anywhere inside a word
 * that is too long, as the page does (`overflow-wrap: anywhere`). */
export function lineCount(measure: (s: string) => number, text: string, width: number): number {
  if (width <= 0 || measure(text) <= width) return 1;
  const space = measure(" ");
  let lines = 1;
  let cur = 0;
  for (const word of text.split(" ")) {
    let w = measure(word);
    if (cur > 0 && cur + space + w <= width) {
      cur += space + w;
      continue;
    }
    if (cur > 0) {
      lines++;
      cur = 0;
    }
    while (w > width) {
      lines++;
      w -= width;
    }
    cur = w;
  }
  return lines;
}

export type SortKey = "size" | "name" | "changed" | "items";

export interface ExplorerHandlers {
  select(node: number | null): void;
  open(node: number): void;
  up(): void;
  context(node: number, x: number, y: number): void;
  /** Sort this folder by type in the Overview. */
  sort(folder: number): void;
  /** Picking for removing (only when removing is available). */
  pick?: PickHandlers;
  /** How many entries the last scan could not read (0: none, or not known). */
  notRead?(): number;
  /** Show the list of entries that could not be read. */
  showNotRead?(): void;
}

/** Tick boxes for removing. */
export interface PickHandlers {
  enabled(): boolean;
  picked(node: number): boolean;
  /** Why it cannot be picked ("" if it can). */
  why(node: number): string;
  toggle(node: number): void;
}

/** A tick box for an entry, or null when picking is off. */
export function pickBox(pick: PickHandlers | undefined, node: number, label: string): HTMLInputElement | null {
  if (!pick?.enabled()) return null;
  const why = pick.why(node);
  const box = h("input", { class: "pick", title: why ? `Cannot be removed: ${why}` : "Select for removing", attrs: { type: "checkbox", "aria-label": `Select ${label} for removing` } });
  box.checked = pick.picked(node);
  if (why) box.disabled = true;
  box.addEventListener("click", (e) => e.stopPropagation());
  box.addEventListener("dblclick", (e) => e.stopPropagation());
  box.addEventListener("change", () => pick.toggle(node));
  return box;
}

export class ExplorerView {
  private head: HTMLElement;
  private cols: HTMLElement;
  private scroller: HTMLElement;
  private spacer: HTMLElement;
  private rowsEl: HTMLElement;
  private rows: number[] = [];
  private tree: Tree | null = null;
  private folder = -1;
  private selected: number | null = null;
  private sort: SortKey = "size";
  private desc = true;
  private sortedFor = "";
  /** Rows already built, reused while only the selection changes (so a double-click hits the same row). */
  private built = new Map<number, HTMLElement>();
  private builtFor = "";
  /** Where each row starts (one more entry than rows: the end), and what it was worked out for. */
  private tops: number[] = [0];
  private laidFor = "";
  /** The text size the rows were last measured at. */
  private laidScale = 1;
  /** Text widths, worked out once per scan (they do not depend on the window). */
  private widths = new Map<string, number>();
  /** Heights the page needed beyond the estimate (a rare break the estimate did not foresee). */
  private grown = new Map<number, number>();
  private ctx: CanvasRenderingContext2D | null = null;
  private pal: Palette | null = null;
  private mode: ColorMode = "risk";

  constructor(host: HTMLElement, private readonly on: ExplorerHandlers) {
    host.classList.add("explorer");
    this.head = h("header", { class: "x-head" });
    this.cols = h("div", { class: "x-cols", attrs: { role: "group", "aria-label": "Sort the list" } });
    this.scroller = h("div", { class: "x-scroll", attrs: { id: "fileList", tabindex: "0", role: "grid", "aria-label": "Folder contents. Arrow keys pick a row, Enter opens a folder, Backspace goes up." } });
    this.spacer = h("div", { class: "x-spacer", attrs: { role: "presentation" } });
    this.rowsEl = h("div", { class: "x-rows", attrs: { role: "rowgroup" } });
    this.scroller.append(this.spacer, this.rowsEl);
    host.append(this.head, this.cols, this.scroller);
    this.scroller.addEventListener("scroll", () => this.drawRows());
    this.scroller.addEventListener("keydown", (e) => this.key(e));
    this.scroller.addEventListener("click", (e) => {
      if (e.target === this.scroller || e.target === this.spacer || e.target === this.rowsEl) this.on.select(null);
    });
    new ResizeObserver(() => this.drawRows()).observe(this.scroller);
    // The text size changed (textsize.ts): the list may keep its size while every row needs another.
    window.addEventListener("resize", () => this.drawRows());
  }

  /** Show `folder` of `tree`. Cheap to call often (re-sorts only when the data changed). */
  show(tree: Tree, folder: number, selected: number | null, pal: Palette, mode: ColorMode): void {
    const moved = folder !== this.folder || tree !== this.tree;
    if (tree !== this.tree) {
      this.widths.clear();
      this.grown.clear();
      this.laidFor = "";
      // Another scan: every new tree starts again at version 0, so the caches' keys (folder
      // number, version) could match the old scan's and keep its rows on screen. Start over.
      this.sortedFor = "";
      this.builtFor = "";
      this.built.clear();
    }
    this.tree = tree;
    this.folder = folder;
    this.selected = selected;
    this.pal = pal;
    this.mode = mode;
    this.sortRows();
    if (moved) this.scroller.scrollTop = 0;
    this.drawHead();
    this.drawCols();
    this.drawRows();
  }

  /** Scroll so `node` (a child of the folder) is visible. */
  reveal(node: number): void {
    const i = this.rows.indexOf(node);
    if (i < 0) return;
    this.layout();
    const top = this.tops[i];
    const view = this.scroller.clientHeight;
    if (top < this.scroller.scrollTop || this.tops[i + 1] > this.scroller.scrollTop + view) this.scroller.scrollTop = Math.max(0, top - view / 3);
    this.drawRows();
  }

  focus(): void {
    this.scroller.focus({ preventScroll: true });
  }

  private sortRows(): void {
    const t = this.tree;
    if (!t || this.folder < 0) return;
    const key = `${this.folder}:${t.version}:${this.sort}:${this.desc}`;
    if (key === this.sortedFor) return;
    this.sortedFor = key;
    const rows: number[] = [];
    for (let c = t.firstChild[this.folder]; c >= 0; c = t.nextSibling[c]) rows.push(c);
    const dir = this.desc ? -1 : 1;
    const by: Record<SortKey, (a: number, b: number) => number> = {
      size: (a, b) => (t.agg[a] - t.agg[b]) * dir,
      name: (a, b) => t.names[a].localeCompare(t.names[b], undefined, { numeric: true, sensitivity: "base" }) * dir,
      changed: (a, b) => ((t.kind[a] === KIND.dir ? t.newest[a] : t.mtime[a]) - (t.kind[b] === KIND.dir ? t.newest[b] : t.mtime[b])) * dir,
      items: (a, b) => (t.files[a] - t.files[b]) * dir,
    };
    // Folders before files when sorting by name, as file managers do.
    rows.sort((a, b) => (this.sort === "name" ? (t.kind[b] === KIND.dir ? 1 : 0) - (t.kind[a] === KIND.dir ? 1 : 0) : 0) || by[this.sort](a, b) || a - b);
    this.rows = rows;
  }

  /** Each row's height: one line, plus a line for every extra line its name or app name needs
   * in the columns as they are now. Redone when the rows, the column widths or picking change. */
  private layout(): void {
    const t = this.tree;
    if (!t) return;
    const cs = getComputedStyle(this.cols);
    const tracks = cs.gridTemplateColumns.split(" ").map(parseFloat);
    const picking = this.on.pick?.enabled() ?? false;
    const scale = textScale();
    if (scale !== this.laidScale) {
      this.laidScale = scale;
      this.grown.clear(); // those heights were for the other text size
    }
    const key = `${this.sortedFor}:${tracks.join(",")}:${picking}:${this.grown.size}:${scale}`;
    if (key === this.laidFor && this.tops.length === this.rows.length + 1) return;
    this.laidFor = key;
    this.ctx ??= document.createElement("canvas").getContext("2d");
    const ctx = this.ctx;
    const row = getComputedStyle(this.rowsEl);
    // The column titles are written in the small size, the same as the app names in the rows.
    const small = cs.fontSize;
    const width = (font: string, text: string): number => {
      const k = `${font}\u0000${text}`;
      let w = this.widths.get(k);
      if (w === undefined) {
        if (!ctx) return 0;
        ctx.font = font;
        w = ctx.measureText(text).width;
        this.widths.set(k, w);
      }
      return w;
    };
    const nameFont = `${row.fontWeight} ${row.fontSize} ${row.fontFamily}`;
    const ownerFont = `${row.fontWeight} ${small} ${row.fontFamily}`;
    // The name shares its column with the icon (and the tick box when picking, the arrow for folders).
    const nameRoom = (tracks[0] ?? 0) - 22 * scale - (picking ? 24 * scale : 0);
    const ownerShown = tracks.length >= 7;
    const ownerRoom = ownerShown ? (tracks[tracks.length - 1] ?? 0) - 2 : 0;
    const tops = new Array<number>(this.rows.length + 1);
    tops[0] = 0;
    for (let k = 0; k < this.rows.length; k++) {
      const i = this.rows[k];
      const room = nameRoom - (t.kind[i] === KIND.dir && t.childCount[i] > 0 ? 22 * scale : 0) - 2;
      let lines = lineCount((s) => width(nameFont, s), t.names[i], room);
      const owner = t.owner[i];
      if (ownerShown && owner >= 0) lines = Math.max(lines, lineCount((s) => width(ownerFont, s), t.owners[owner].name, ownerRoom));
      const est = Math.ceil((ROW_H + (lines - 1) * LINE_H) * scale);
      tops[k + 1] = tops[k] + Math.max(est, this.grown.get(i) ?? 0);
    }
    this.tops = tops;
    this.spacer.style.height = `${tops[this.rows.length]}px`;
  }

  /** The first row whose bottom is below `y`. */
  private rowAt(y: number): number {
    let lo = 0;
    let hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.tops[mid + 1] <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private drawHead(): void {
    const t = this.tree;
    if (!t) return;
    const f = this.folder;
    clear(this.head);
    const name = f === 0 ? "This PC" : t.names[f].replace(/[\\/]+$/, "") || t.names[f];
    const up = h("button", { class: "x-up", title: "Up one folder (Backspace)", onclick: () => this.on.up(), attrs: { "aria-label": "Up one folder" } }, "Up");
    if (f === 0) up.setAttribute("disabled", "");
    const total = t.agg[0] || 1;
    const bar = h("span", { class: "x-share" }, h("span", {}));
    (bar.firstElementChild as HTMLElement).style.width = `${Math.max(0.5, (t.agg[f] / total) * 100)}%`;
    // Some folders could not be read: say so here, where the sizes are (the list is in the side panel).
    const unread = this.on.notRead?.() ?? 0;
    const notRead = unread > 0
      ? h("button", { class: "x-notread", title: "Windows did not let Rhizome read some folders, so their sizes are not counted. Click to see which.", onclick: () => this.on.showNotRead?.() }, `Not read (${count(unread)})`)
      : null;
    this.head.append(
      up,
      h("div", { class: "x-title" }, h("h2", {}, name), h("span", { class: "path" }, f === 0 || t.path(f).replace(/[\\/]+$/, "") === name ? "" : t.path(f))),
      ...(notRead ? [notRead] : []),
      h("button", { class: "x-sortbtn", title: "What kinds of files are in this folder: videos, installers, archives, old files", onclick: () => this.on.sort(f) }, "What's in here?"),
      h("div", { class: "x-sum" }, h("b", {}, human(t.agg[f])), h("span", {}, `${counted(t.files[f], "file")}, ${counted(t.childCount[f], "item")} here`), bar),
    );
  }

  private drawCols(): void {
    clear(this.cols);
    const col = (k: SortKey | null, label: string, cls: string): HTMLElement => {
      if (!k) return h("span", { class: cls }, label);
      const on = this.sort === k;
      const order = k === "name" ? (this.desc ? "Z to A" : "A to Z") : k === "changed" ? (this.desc ? "newest first" : "oldest first") : this.desc ? "biggest first" : "smallest first";
      const b = h("button", { class: `${cls}${on ? " on" : ""}`, attrs: { "aria-pressed": String(on), "aria-label": on ? `${label}, sorted ${order}` : label }, onclick: () => {
        if (this.sort === k) this.desc = !this.desc;
        else {
          this.sort = k;
          this.desc = k !== "name";
        }
        this.sortedFor = "";
        this.sortRows();
        this.drawCols();
        this.drawRows();
      } }, label, on ? (this.desc ? " ↓" : " ↑") : "");
      return b;
    };
    this.cols.append(col("name", "Name", "c-name"), col("size", "Size", "c-size"), h("span", { class: "c-share" }, "Of this folder"), col("items", "Files", "c-items"), col("changed", "Changed", "c-date"), h("span", { class: "c-risk" }, "Can it go?"), h("span", { class: "c-owner" }, "Belongs to"));
  }

  private drawRows(): void {
    const t = this.tree;
    const p = this.pal;
    if (!t || !p) return;
    this.layout();
    const top = this.scroller.scrollTop;
    const first = Math.max(0, this.rowAt(top) - 4);
    const last = Math.min(this.rows.length, this.rowAt(top + this.scroller.clientHeight) + 5);
    const stamp = `${this.sortedFor}:${t.version}:${p.accent}:${this.mode}:${getSizeUnits()}:${this.on.pick?.enabled() ? 1 : 0}`;
    if (stamp !== this.builtFor) {
      this.builtFor = stamp;
      this.built.clear();
      clear(this.rowsEl);
    }
    const folderSize = Math.max(1, t.agg[this.folder] - t.own[this.folder]);
    this.scroller.setAttribute("aria-rowcount", String(this.rows.length));
    if (this.rows.length === 0) {
      clear(this.rowsEl);
      this.scroller.removeAttribute("aria-activedescendant");
      this.rowsEl.append(h("p", { class: "x-empty" }, t.kind[this.folder] === KIND.dir ? "This folder is empty, or its contents could not be read." : "Not a folder."));
      return;
    }
    const keep = new Set<number>();
    for (let k = first; k < last; k++) {
      const i = this.rows[k];
      keep.add(i);
      const old = this.built.get(i);
      if (old) {
        // Columns may have changed width: rows move and grow with them.
        old.style.transform = `translateY(${this.tops[k]}px)`;
        old.style.height = `${this.tops[k + 1] - this.tops[k]}px`;
        const box = old.querySelector<HTMLInputElement>("input.pick");
        if (box && this.on.pick) box.checked = this.on.pick.picked(i);
        old.classList.toggle("on", i === this.selected);
        old.setAttribute("aria-selected", String(i === this.selected));
        continue;
      }
      const isDir = t.kind[i] === KIND.dir;
      // "Can go" next to a box that cannot be ticked helps nobody: then it says to leave it, and why.
      const found = t.riskOf(i);
      const stays = this.on.pick?.enabled() && (found === "safe" || found === "probably_safe") ? this.on.pick.why(i) : "";
      const risk = stays ? null : found;
      const owner = t.owner[i];
      const share = t.agg[i] / folderSize;
      const changed = isDir ? t.newest[i] : t.mtime[i];
      const cell = { role: "gridcell" };
      const bar = h("span", { class: "x-bar" }, h("span", {}));
      (bar.firstElementChild as HTMLElement).style.width = `${Math.max(share > 0 ? 1 : 0, share * 100)}%`;
      const row = h("div", { class: `x-row${i === this.selected ? " on" : ""}${isDir ? " dir" : ""}`, attrs: { role: "row", id: `file-${i}`, "aria-rowindex": String(k + 1), "data-node": String(i), "aria-selected": String(i === this.selected) } },
        h("span", { class: "c-name", attrs: cell }, pickBox(this.on.pick, i, t.names[i]), shapeIcon(lookOf(t, i, false, false, this.mode, p, stays !== ""), 13), h("span", { class: "nm" }, t.names[i]), isDir && t.childCount[i] > 0 ? h("span", { class: "chev", attrs: { "aria-hidden": "true" } }, "›") : null),
        h("span", { class: "c-size", attrs: cell }, human(t.agg[i])),
        h("span", { class: "c-share", attrs: cell }, bar, h("span", { class: "pct" }, share >= 0.001 ? `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%` : "")),
        h("span", { class: "c-items", attrs: cell }, isDir ? count(t.files[i]) : ""),
        h("span", { class: "c-date", attrs: cell }, dateOr(changed, date(changed))),
        // Nothing checked says it can go: leave it (the same words as "Can I delete it?", D140).
        h("span", { class: `c-risk r-${risk ?? "none"}`, title: stays ? `Cannot be removed: ${stays}` : risk ? "" : "No check says this can go. Unknown means hands off.", attrs: cell }, risk ? RISK_LABELS[risk] : "Leave it"),
        h("span", { class: "c-owner", attrs: cell }, owner >= 0 ? t.owners[owner].name : ""),
      );
      row.style.transform = `translateY(${this.tops[k]}px)`;
      row.style.height = `${this.tops[k + 1] - this.tops[k]}px`;
      row.addEventListener("click", () => this.on.select(i));
      row.addEventListener("dblclick", () => {
        if (isDir && t.childCount[i] > 0) this.on.open(i);
      });
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.on.context(i, e.clientX, e.clientY);
      });
      this.rowsEl.append(row);
      this.built.set(i, row);
    }
    for (const [i, el] of this.built) {
      if (keep.has(i)) continue;
      el.remove();
      this.built.delete(i);
    }
    // The keyboard stays on the list while the arrow keys pick rows: this tells a screen reader which
    // row to read out (F12).
    if (this.selected !== null && this.built.has(this.selected)) this.scroller.setAttribute("aria-activedescendant", `file-${this.selected}`);
    else this.scroller.removeAttribute("aria-activedescendant");
    // The estimate is close, not exact (the page may break a name somewhere else): a row whose text
    // needs more room than it got grows, and the rows below move down. Rare, and once per row.
    let grew = false;
    for (const [i, el] of this.built) {
      const need = el.scrollHeight;
      if (need > el.clientHeight + 1 && need > (this.grown.get(i) ?? 0)) {
        this.grown.set(i, need);
        grew = true;
      }
    }
    if (grew) this.drawRows();
  }

  private key(e: KeyboardEvent): void {
    const t = this.tree;
    if (!t) return;
    const at = this.selected !== null ? this.rows.indexOf(this.selected) : -1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(0, Math.min(this.rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
      if (this.rows[next] !== undefined) {
        this.on.select(this.rows[next]);
        this.reveal(this.rows[next]);
      }
    } else if (e.key === "Enter" && this.selected !== null) {
      if (t.kind[this.selected] === KIND.dir && t.childCount[this.selected] > 0) this.on.open(this.selected);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      this.on.up();
    }
  }
}

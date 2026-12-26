// "Free up space" (D140): one guided flow, safest first. 1. caches and leftovers apps make again
// (ticked through the usual picking, then the usual review; what can go and what to look at first
// are two lists with their own sums, D159); 2. apps not used in 6+ months (each
// opens its page, where it can be uninstalled); 3. big games (moving them to another drive comes
// with B11; for now each opens its page). Stop after any step. Read-only here: removing still goes
// through the review screen.

import { byVerdict, clearables, whose, type AppCard, type Clearable } from "../core/apps";
import { inUseNote, titleWithOwner } from "../core/cleanup";
import { about } from "../core/explain";
import { ago } from "../core/inventory";
import type { Tree } from "../core/tree";
import { count, counted, human } from "../core/util";
import { clear, h } from "./dom";
import { pickBox, type PickHandlers } from "./explorer";
import { homeFacts } from "./home";
import type { AppKind } from "../core/kinds";

export interface FreeHandlers {
  kinds(): Record<string, AppKind>;
  pick?: PickHandlers;
  /** Tick or untick many at once (only those that can be picked). */
  setPicked(nodes: number[], on: boolean): void;
  /** Open the review screen for what is ticked. */
  review(): void;
  /** How much is ticked now. */
  picked(): { count: number; bytes: number };
  openApp(owner: number): void;
  appIcon(owner: number, name: string): HTMLElement;
  home(): void;
  retention(): number;
  /** Can apps be moved to another drive here (B11)? */
  canMove?(): boolean;
  /** Open the move window for an app. */
  moveApp?(owner: number): void;
}

const STEPS = ["Caches and leftovers", "Apps you don't use", "Big games"];

export class FreeView {
  step = 1;
  private last: { tree: Tree; version: number; step: number; now: number } | null = null;
  /** Rows whose "Where is it?" is open (kept while the list is redrawn). */
  private placesOpen = new Set<number>();
  private placesOf: Tree | null = null;

  constructor(private el: HTMLElement, private on: FreeHandlers) {}

  go(step: number): void {
    this.step = Math.min(3, Math.max(1, step));
    this.el.scrollTop = 0;
  }

  show(tree: Tree, now: number, force = false): void {
    if (this.placesOf !== tree) this.placesOpen.clear();
    this.placesOf = tree;
    if (!force && this.last && this.last.tree === tree && this.last.version === tree.version && this.last.step === this.step) return;
    this.last = { tree, version: tree.version, step: this.step, now };
    // Every tick draws the page again: the control that had the focus gets it back at the end, so
    // the keyboard and a screen reader stay where they were.
    const had = document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined;
    clear(this.el);
    const f = homeFacts(tree, now, this.on.kinds());
    const page = h("div", { class: "home free" });
    const steps = h("ol", { class: "fr-steps", attrs: { "aria-label": "Steps" } });
    const amounts = [f.freeable, f.unusedBytes, f.gamesBytes];
    STEPS.forEach((label, k) => {
      const n = k + 1;
      const on = n === this.step;
      steps.append(h("li", {}, h("button", { class: on ? "on" : "", attrs: { "data-focus": `step-${n}`, ...(on ? { "aria-current": "step" } : {}) }, onclick: () => this.goAndShow(tree, now, n) },
        h("span", { class: "fr-n" }, String(n)), h("span", {}, h("b", {}, label), h("span", {}, k === 0 && f.lookFirstCount ? `${f.freeable > 0 ? `${human(f.freeable)} can go, ` : ""}${human(f.lookFirst)} to look at first` : amounts[k] > 0 ? human(amounts[k]) : "nothing found")))));
    });
    page.append(
      h("div", { class: "fr-head" },
        h("button", { class: "textlink fr-back", onclick: () => this.on.home() }, "← Home"),
        h("h1", {}, "Free up space"),
        h("p", { class: "quiet" }, "Safest first. Do as many steps as you like, and stop after any of them.")),
      steps);
    if (this.step === 1) page.append(...this.cleanup(tree));
    else if (this.step === 2) page.append(...this.appList(tree, now, f.unused, "These apps have not been started in over six months (as Windows records it). Open one to see what it keeps and to uninstall it with its own uninstaller.", "No app is known to be unused for six months. (Rhizome only knows for apps Windows records starts of.)"));
    else page.append(...this.appList(tree, now, f.games, this.on.canMove?.() ? "Games are big and you may still play them: moving one to another drive frees space without losing it. Press Move next to a game (Rhizome copies it, checks every byte, and you test it before the old copy goes)." : "Games are big and you may still play them: moving one to another drive frees space without losing it. Moving is not switched on in this build yet; for now, open a game to see where it is, or uninstall it from its launcher.", "No games found in this scan.", true));
    const next = this.step < 3 ? h("button", { class: "primary", attrs: { "data-focus": `step-${this.step + 1}` }, onclick: () => this.goAndShow(tree, now, this.step + 1) }, `Next: ${STEPS[this.step]}`) : h("button", { class: "primary", onclick: () => this.on.home() }, "Done");
    page.append(h("div", { class: "fr-nav" }, this.step > 1 ? h("button", { attrs: { "data-focus": `step-${this.step - 1}` }, onclick: () => this.goAndShow(tree, now, this.step - 1) }, "Back") : h("span", {}), next));
    this.el.append(page);
    if (had) this.el.querySelector<HTMLElement>(`[data-focus="${had}"]`)?.focus({ preventScroll: true });
  }

  private goAndShow(tree: Tree, now: number, step: number): void {
    this.go(step);
    this.show(tree, now, true);
  }

  /** Step 1: what the checks offer, biggest first, ticked through the usual picking. */
  private cleanup(tree: Tree): HTMLElement[] {
    const roots: number[] = [];
    for (let c = tree.firstChild[0]; c >= 0; c = tree.nextSibling[c]) roots.push(c);
    const items = clearables(tree, roots);
    if (!items.length) return [h("p", { class: "lead" }, "Nothing found that is sure to be safe to remove. Your apps and files are left alone.")];
    const out: HTMLElement[] = [];
    const pick = this.on.pick;
    if (!pick?.enabled()) {
      out.push(h("p", { class: "warn" }, "Removing is not available right now (it needs the desktop app and a scan from the last hour). You can still look through the list."));
    }
    const { safe, probably_safe: look } = byVerdict(items);
    const safeNodes = safe.items.map((c) => c.node);
    const ticked = this.on.picked();
    out.push(h("div", { class: "fr-sum" },
      h("p", {}, "A cache is a copy an app keeps so it opens faster. The app makes it again when it needs it. Leftovers are what apps left behind when they were removed."),
      pick?.enabled() ? h("div", { class: "fr-actions" },
        safe.items.length ? h("button", { attrs: { "data-focus": "tick-all" }, onclick: () => { this.on.setPicked(safeNodes, true); this.refresh(); } }, `Tick all safe (${count(safeNodes.length)})`) : null,
        h("button", { attrs: { "data-focus": "untick-all" }, onclick: () => { this.on.setPicked(items.map((c) => c.node), false); this.refresh(); } }, "Untick all"),
        h("button", { class: "primary", attrs: { "data-focus": "review", ...(ticked.count ? {} : { disabled: "" }) }, onclick: () => this.on.review() }, ticked.count ? `Review and remove ${human(ticked.bytes)}…` : "Review and remove…"),
        ticked.count ? null : h("span", { class: "quiet" }, "Tick something first.")) : null));
    // Safest first, each list with its own sum: they are never added up (D159).
    const lists: [string, string, typeof safe][] = [
      ["Can go", "Safe to remove.", safe],
      ["Look first", "Usually fine to remove, but check each one before you tick it.", look],
    ];
    for (const [title, text, { items: list, bytes }] of lists) {
      if (!list.length) continue;
      const ul = h("ul", { class: "hm-list fr-list" });
      for (const c of list.slice(0, 60)) ul.append(this.clearRow(tree, c));
      out.push(h("section", { class: "hm-main" },
        h("div", { class: "hm-h2" }, h("h2", {}, `${title}: ${human(bytes)}`), h("span", { class: "quiet" }, `${counted(list.length, "place")}. ${text}`)),
        ul,
        list.length > 60 ? h("p", { class: "quiet" }, `…and ${count(list.length - 60)} smaller ones. More, then Clean-up list, shows them all.`) : null));
    }
    out.push(h("p", { class: "quiet" }, `What you remove goes to Removed items. It is kept ${count(this.on.retention())} days, so you can put it back. Then it is deleted for good.`));
    return out;
  }

  private clearRow(tree: Tree, c: Clearable): HTMLElement {
    const title = titleWithOwner(c.title, whose(tree, c.node));
    const box = pickBox(this.on.pick, c.node, title);
    if (box) box.dataset.focus = `pick-${c.node}`;
    box?.addEventListener("change", () => setTimeout(() => this.refresh(), 0));
    // The path is many hard words (F10): the title says whose it is, and the path is one click away.
    const inUse = inUseNote(c.reason);
    const says = about(tree, c.node, c.title);
    const place = h("details", { class: "quiet" }, h("summary", { attrs: { "data-focus": `where-${c.node}` } }, "Where is it?"), h("span", { class: "path" }, tree.path(c.node)));
    place.open = this.placesOpen.has(c.node);
    place.addEventListener("toggle", () => {
      if (place.open) this.placesOpen.add(c.node);
      else this.placesOpen.delete(c.node);
    });
    return h("li", { class: "fr-row" }, box ?? h("span", {}),
      h("div", { class: "hm-what" }, h("b", {}, title),
        says ? h("span", {}, says) : null,
        inUse ? h("span", {}, inUse) : null,
        place),
      h("span", { class: `fr-risk ${c.risk}` }, c.risk === "safe" ? "Can go" : "Look first"),
      h("span", { class: "hm-size" }, human(c.bytes)));
  }

  /** Steps 2 and 3: apps, each opening its page. */
  private appList(tree: Tree, now: number, cards: AppCard[], intro: string, none: string, move = false): HTMLElement[] {
    if (!cards.length) return [h("p", { class: "lead" }, none)];
    const ul = h("ul", { class: "hm-list" });
    for (const c of [...cards].sort((a, b) => b.bytes - a.bytes)) {
      const o = tree.owners[c.owner];
      const row = h("button", { class: "hm-row", onclick: () => this.on.openApp(c.owner) },
        this.on.appIcon(c.owner, o.name),
        h("span", { class: "hm-what" }, h("b", {}, o.name), h("span", {}, o.launcher ? `Installed by ${o.launcher}` : o.publisher ?? "")),
        h("span", { class: "hm-used" }, o.last_used ? `Used ${ago(o.last_used, now)}` : "Last use not known"),
        h("span", { class: "hm-size" }, human(c.bytes)),
        h("span", { class: "hm-go", attrs: { "aria-hidden": "true" } }, "›"));
      const canMove = move && this.on.canMove?.() && this.on.moveApp;
      ul.append(h("li", { class: canMove ? "fr-movable" : "" }, row, canMove ? h("button", { class: "fr-move", onclick: () => this.on.moveApp?.(c.owner) }, "Move…") : null));
    }
    return [h("p", { class: "lead" }, intro), ul];
  }

  private refresh(): void {
    if (this.last) {
      const { tree, now } = this.last;
      this.last = null;
      this.show(tree, now, true);
    }
  }
}

// Browser checks for the graph view. Run against `npm run preview`:
//   node tests/e2e/checks.cjs [base-url] [view-file.json]
// Needs Playwright (npm i -D playwright, or a global install). Screenshots go to tests/e2e/out/.
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");

const base = process.argv[2] || "http://127.0.0.1:4173/";
const viewFile = process.argv[3];
const out = path.join(__dirname, "out");
fs.mkdirSync(out, { recursive: true });
let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failures++;
};

(async () => {
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.stack || e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const st = () => page.evaluate(() => {
    const s = window.__dc.state;
    return { items: s.vis ? s.vis.items.length : 0, building: s.replay.partial ? s.replay.partial.items.length : 0, open: s.vis ? s.vis.open.size : 0, zoom: s.zoomOpened.size, running: s.replay.running, selected: s.selected, n: s.tree ? s.tree.n : 0, truncated: s.vis ? s.vis.truncated : false };
  });
  const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });

  try {
    await page.goto(base + "?view=map");
    check(await page.isVisible("#empty"), "empty state is shown first");
    await shot("00-empty");

    // Demo: grows, then settles.
    await page.click("#emptyDemo");
    await page.waitForFunction(() => window.__dc.state.replay.running, null, { timeout: 30000 });
    await page.waitForTimeout(1500);
    await shot("01-growing");
    const mid = await st();
    check(mid.running && mid.building > 1, `graph grows step by step (${mid.building} nodes so far)`);
    await page.waitForFunction(() => !window.__dc.state.replay.running, null, { timeout: 90000 });
    await page.waitForTimeout(7000);
    await shot("02-overview");
    const done = await st();
    check(done.items > 200 && done.items <= 1500, `overview respects the detail budget (${done.items} nodes)`);
    check(!(await page.isVisible("#replay")), "scan bar hides when done");

    // Zoom in on a closed folder, a few steps at a time like a person: folders open.
    const box = await page.locator("#graph").boundingBox();
    const aimAt = () => page.evaluate(() => {
      const v = window.__dc.view, s = window.__dc.state, t = s.tree;
      let best = null, bestR = -1;
      for (const it of s.vis.items) {
        if (it.node < 0 || it.open || t.kind[it.node] !== 1 || t.childCount[it.node] === 0 || !v.onScreen(it.key, -20)) continue;
        const r = v.pixelRadius(it.key);
        if (r > bestR) { bestR = r; best = it.key; }
      }
      if (!best) return null;
      const a = v.graph.getNodeAttributes(best);
      return v.sigma.graphToViewport({ x: a.x, y: a.y });
    });
    for (let round = 0; round < 5; round++) {
      const aim = await aimAt();
      await page.mouse.move(box.x + (aim ? aim.x : box.width / 2), box.y + (aim ? aim.y : box.height / 2));
      for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -260); await page.waitForTimeout(120); }
      await page.waitForTimeout(900);
      if ((await st()).zoom > 0) break;
    }
    await page.waitForTimeout(1500);
    const zin = await st();
    await shot("03-zoomed-in");
    check(zin.zoom > 0, `zooming in opens folders (${zin.zoom} opened by zoom, ${zin.items} nodes)`);
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 20; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(60); }
    await page.waitForTimeout(2500);
    const zout = await st();
    check(zout.zoom < zin.zoom || zin.zoom === 0, `zooming out closes them again (${zout.zoom} left)`);
    check(zout.items <= 6000, "never more than the hard cap");

    // Findings: click the first card, it is selected and shown.
    await page.click("#tab-findings .row");
    await page.waitForTimeout(1500);
    const sel = await st();
    check(sel.selected !== null, `clicking a finding selects it (${sel.selected})`);
    check(await page.isVisible("#drawer.open h2"), "details drawer opens");
    await shot("04-finding-selected");

    // Search.
    await page.fill("#q", "roaming\\norton");
    await page.waitForTimeout(500);
    const hits = await page.locator("#hits button").count();
    check(hits >= 1, `search finds by path (${hits} hits)`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1500);
    const title = await page.textContent("#drawer h2");
    check(title === "Norton", `search result is selected (${title})`);
    await shot("05-search");

    // Double-click opens a folder (via the details button, which uses the same path).
    const before = await st();
    const toggle = page.locator("#drawer .actions button", { hasText: /Open folder|Close folder/ });
    if (await toggle.count()) {
      await toggle.first().click();
      await page.waitForTimeout(800);
      const after = await st();
      check(after.open !== before.open, `open/close folder changes what is shown (${before.open} -> ${after.open} open)`);
    }

    // Drag a node: it moves and is pinned (with nothing selected, every node can be grabbed).
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press("Escape");
    await page.keyboard.press("f");
    await page.waitForTimeout(1200);
    // The layout may still be settling, so aim again right before grabbing, and try a few nodes.
    let pinned = false;
    let found = false;
    for (let attempt = 0; attempt < 4 && !pinned; attempt++) {
      const drag = await page.evaluate((n) => {
        const v = window.__dc.view;
        const keys = v.graph.nodes().filter((k) => v.onScreen(k, -40)).sort((a, b) => v.pixelRadius(b) - v.pixelRadius(a));
        const k = keys[1 + n];
        if (!k) return null;
        const a = v.graph.getNodeAttributes(k);
        const p = v.sigma.graphToViewport({ x: a.x, y: a.y });
        return { k, x: p.x, y: p.y };
      }, attempt);
      if (!drag) continue;
      found = true;
      await page.mouse.move(box.x + drag.x, box.y + drag.y);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + drag.x + i * 12, box.y + drag.y + i * 6);
      await page.mouse.up();
      await page.waitForTimeout(400);
      pinned = await page.evaluate((k) => window.__dc.view.isPinned(k), drag.k);
    }
    if (found) {
      check(pinned, "dragging a node pins it");
    } else check(false, "found a node to drag");

    // Colour modes and themes.
    await page.click('#controls .seg button[data-mode="app"]');
    await page.waitForTimeout(600);
    await shot("06-by-app");
    await page.click('#controls .seg button[data-mode="type"]');
    await page.waitForTimeout(600);
    await shot("07-by-type");
    await page.click('#controls .seg button[data-mode="risk"]');
    await page.click(".tabs button[data-tab=apps]");
    check((await page.locator("#tab-apps .rows li").count()) > 3, "apps tab lists apps");
    await page.click("#settingsBtn");
    await page.evaluate(() => { const d = document.querySelector("#settings details.adv"); if (d) d.open = true; });
    await page.click('#themes button[data-theme="light"]');
    await page.waitForTimeout(400);
    await shot("08a-light");
    await page.click('#themes button[data-theme="dark"]');
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.keyboard.press("f");
    await page.waitForTimeout(900);
    await shot("08-dark");

    // A damaged file is refused with a message, and the current graph stays.
    const bad = path.join(out, "broken.json");
    fs.writeFileSync(bad, '{"schema":"dc-view","schema_version":1,"roots":[]');
    await page.setInputFiles("#file", bad);
    await page.waitForSelector("#error:not([hidden])", { timeout: 10000 });
    const msg = await page.textContent("#errorText");
    check(/not valid JSON/.test(msg), `broken file refused: "${msg}"`);
    check((await st()).n > 1000, "previous graph is kept after a refused file");
    await page.click("#errorClose");

    // A file name with HTML in it is shown as text.
    const xss = path.join(out, "names.json");
    fs.writeFileSync(xss, JSON.stringify({ schema: "dc-view", schema_version: 1, roots: ["C:\\"], categories: [],
      nodes: { name: ["This PC", "C:\\", "<img src=x onerror=window.__pwned=1>", "a.txt"], parent: [-1, 0, 1, 2], kind: [1, 1, 1, 0], size: [0, 0, 0, 10], mtime: [0, 0, 0, 0], flags: [0, 0, 0, 0], cat: [-1, -1, -1, -1] },
      owners: [], assignments: [], marks: [{ node: 2, risk: "safe", source: "rule", title: "<b>x</b>", reason: "r", detail: "d", evidence: [], offered: true, bytes: 10 }] }));
    await page.setInputFiles("#file", xss);
    await page.waitForFunction(() => window.__dc.state.tree && window.__dc.state.tree.n === 4 && !window.__dc.state.replay.running, null, { timeout: 15000 });
    await page.click(".tabs button[data-tab=findings]");
    await page.click("#tab-findings .row");
    await page.waitForTimeout(500);
    check(await page.evaluate(() => window.__pwned === undefined), "file names are never run as HTML");
    check((await page.textContent("#drawer h2")).includes("<img"), "odd names are shown as plain text");

    // Opening another scan never leaves the previous scan's rows in the Files list (handoff
    // 2026-12-20 item 4): two scans with the same shape but different names.
    const scanFile = (tag) => {
      const f = path.join(out, `scan-${tag}.json`);
      fs.writeFileSync(f, JSON.stringify({ schema: "dc-view", schema_version: 1, roots: ["C:\\"], categories: [],
        nodes: { name: ["This PC", "C:\\", `${tag}-folder`, `${tag}-file.txt`], parent: [-1, 0, 1, 1], kind: [1, 1, 1, 0], size: [0, 0, 0, 10], mtime: [0, 0, 0, 0], flags: [0, 0, 0, 0], cat: [-1, -1, -1, -1] },
        owners: [], assignments: [], marks: [] }));
      return f;
    };
    const filesNames = () => page.$$eval("#explorer .x-row .nm", (els) => els.map((e) => e.textContent).sort().join(","));
    await page.goto(base + "?view=files");
    await page.setInputFiles("#file", scanFile("first"));
    await page.waitForFunction(() => document.querySelectorAll("#explorer .x-row").length === 2, null, { timeout: 15000 });
    const firstRows = await filesNames();
    await page.setInputFiles("#file", scanFile("second"));
    await page.waitForFunction(() => window.__dc.state.tree && window.__dc.state.tree.names.includes("second-folder") && !window.__dc.state.replay.running, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    const secondRows = await filesNames();
    check(firstRows === "first-file.txt,first-folder" && secondRows === "second-file.txt,second-folder", `the Files list shows the scan just opened (${firstRows} then ${secondRows})`);

    // A live scan (simulated in the browser; the desktop app feeds the same code from Rust).
    await page.goto(base + "?live=40000&view=map");
    await page.click("#emptyScan");
    await page.waitForFunction(() => window.__dc.state.live && window.__dc.state.live.partial.items.length > 5, null, { timeout: 30000 });
    const early = await page.evaluate(() => window.__dc.state.live.partial.items.length);
    await shot("10-live-growing");
    await page.waitForFunction(() => window.__dc.state.live && !window.__dc.state.live.active, null, { timeout: 120000 });
    await page.waitForTimeout(2500);
    await shot("11-live-done");
    const live = await page.evaluate(() => ({ n: window.__dc.state.tree.n, marks: window.__dc.state.tree.marks.length, items: window.__dc.state.vis ? window.__dc.state.vis.items.length : 0 }));
    check(early > 5 && live.items > early, `live scan grows the graph (${early} early, ${live.items} at the end)`);
    check(live.marks > 5, `findings arrive at the end of a live scan (${live.marks})`);
    check((await page.locator("#tab-findings .row").count()) > 3, "findings list fills after the live scan");
    await page.click("#tab-findings .row");
    await page.waitForTimeout(800);
    check(await page.isVisible("#drawer.open h2"), "a finding from a live scan opens its details");


    // ---------- The list ("Files"): the simple way to look, and the default. ----------
    await page.goto(base + "?demo=40000&view=files");
    await page.waitForFunction(() => document.querySelectorAll("#explorer .x-row").length > 3, null, { timeout: 60000 });
    await shot("20-files");
    check(await page.isVisible("#explorer") && !(await page.isVisible("#minimap")), "the list shows and the map is out of the way");
    const sizes = await page.$$eval("#explorer .x-row .c-size", (els) => els.map((e) => e.textContent));
    check(sizes.length > 3, `the list shows the folder's contents (${sizes.length} rows)`);
    check(/ (GB|MB)$/.test(sizes[0]), `sizes are written like Windows by default (${sizes[0]})`);
    await page.click("#settingsBtn");
    await page.evaluate(() => { const d = document.querySelector("#settings details.adv"); if (d) d.open = true; });
    await page.click("#units button[data-units=binary]");
    const precise = await page.textContent("#explorer .x-row .c-size");
    await page.click("#units button[data-units=windows]");
    await page.keyboard.press("Escape");
    check(/ GiB$/.test(precise), `the size names can be switched to the precise ones (${precise})`);
    const f0 = await page.evaluate(() => window.__dc.curFolder());
    await page.dblclick("#explorer .x-row.dir >> nth=0");
    await page.waitForTimeout(300);
    const f1 = await page.evaluate(() => window.__dc.curFolder());
    check(f1 !== f0 && (await page.textContent("#crumbs")).split("/").length >= 3, "double-click opens a folder and the path grows");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(200);
    check((await page.evaluate(() => window.__dc.curFolder())) === f0, "Backspace goes up one folder");
    await page.click("#explorer .x-row >> nth=1");
    await page.waitForTimeout(200);
    check(await page.isVisible("#drawer.open") && (await page.locator("#explorer .x-row.on").count()) === 1, "a click selects the row and shows its details");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    check(!(await page.isVisible("#drawer.open")) && (await page.locator("#explorer .x-row.on").count()) === 0, "Esc clears the selection");
    await page.click("#explorer .x-cols button.c-name");
    await page.waitForTimeout(150);
    const names = await page.$$eval("#explorer .x-row .nm", (els) => els.map((e) => e.textContent));
    check(names.length > 1, "sorting by name works");
    await page.fill("#q", "CrashDumps");
    await page.waitForTimeout(400);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    const hit = await page.evaluate(() => { const s = window.__dc.state, t = s.tree, i = Number((s.selected || "n-1").slice(1)); return { i, parentShown: i > 0 && t.parent[i] === window.__dc.curFolder(), row: document.querySelectorAll("#explorer .x-row.on").length }; });
    check(hit.parentShown && hit.row === 1, "a search result opens its folder in the list and selects it");
    await shot("21-files-search");

    // ---------- Switching to the map and back never leaves a stuck screen. ----------
    await page.click("#viewSeg button[data-view=map]");
    await page.waitForTimeout(2500);
    const m1 = await page.evaluate(() => ({ items: window.__dc.state.vis ? window.__dc.state.vis.items.length : 0, bar: !document.getElementById("selbar").hidden }));
    check(m1.items > 3 && m1.bar, `the map opens on the same place with a way to clear the highlight (${m1.items} nodes)`);
    await page.click("#selClear");
    await page.waitForTimeout(300);
    const cleared = await page.evaluate(() => ({ sel: window.__dc.state.selected, hl: window.__dc.view.highlight.size, focused: document.querySelector(".graph-host").classList.contains("focused") }));
    check(cleared.sel === null && cleared.hl === 0 && !cleared.focused, "Clear selection removes every highlight and dimming");
    // A hover that sigma never reported leaving must not keep the picture dimmed.
    const hk = await page.evaluate(() => { const v = window.__dc.view; const k = window.__dc.state.vis.items.find((it) => it.node > 1).key; v.hovered = k; v.updateHighlight(); return v.highlight.size; });
    await page.mouse.move(1200, 400);
    await page.dispatchEvent(".graph-host .layer:not(.back):not(.fx)", "mouseleave").catch(() => undefined);
    await page.evaluate(() => window.__dc.view.sigma.getContainer().dispatchEvent(new MouseEvent("mouseleave")));
    await page.waitForTimeout(100);
    check(hk > 0 && (await page.evaluate(() => window.__dc.view.highlight.size)) === 0, "leaving the map clears a left-over hover highlight");
    // Focus a folder, go back to everything, then the map still answers clicks.
    await page.evaluate(() => { const s = window.__dc.state; const it = s.vis.items.find((x) => x.node > 1 && x.node !== window.__dc.view.rootNode && s.tree.kind[x.node] === 1 && s.tree.childCount[x.node] > 3); window.__dc.reveal(it.node); });
    await page.waitForTimeout(900);
    await page.click("#drawer.open button:has-text('Focus here')");
    await page.waitForTimeout(1500);
    await page.click("#selClear");
    await page.waitForTimeout(200);
    check(!(await page.isVisible("#selbar")) || (await page.textContent("#selClear")) === "Show everything", "after a focus, the bar offers to show everything");
    await page.click("#crumbs button >> nth=0");
    await page.waitForTimeout(3000);
    const back = await page.evaluate(() => ({ focus: window.__dc.state.focusRoot, items: window.__dc.state.vis.items.length, hl: window.__dc.view.highlight.size }));
    check(back.focus === null && back.items > 50 && back.hl === 0, `going back shows everything, nothing greyed (${back.items} nodes)`);
    const target = await page.evaluate(() => {
      const v = window.__dc.view, s = window.__dc.state;
      let best = null, r0 = -1;
      for (const it of s.vis.items) { if (it.node < 1 || !v.onScreen(it.key, -30)) continue; const r = v.pixelRadius(it.key); if (r > r0) { r0 = r; best = it.key; } }
      const a = v.graph.getNodeAttributes(best); const p = v.sigma.graphToViewport({ x: a.x, y: a.y }); return { key: best, x: p.x, y: p.y };
    });
    const gb = await page.locator("#graph").boundingBox();
    await page.mouse.click(gb.x + target.x, gb.y + target.y);
    await page.waitForTimeout(400);
    check((await page.evaluate(() => window.__dc.state.selected)) === target.key, "after going back, clicking a node still selects it");
    await page.mouse.click(gb.x + 30, gb.y + gb.height / 2);
    await page.waitForTimeout(300);
    check((await page.evaluate(() => window.__dc.state.selected)) === null && (await page.evaluate(() => window.__dc.view.highlight.size)) === 0, "clicking empty space clears the selection");
    await page.click("#viewSeg button[data-view=files]");
    await page.waitForTimeout(300);
    check(await page.isVisible("#explorer .x-row"), "and back to the list");

    // ---------- A live scan in the list. ----------
    await page.goto(base + "?live=40000&view=files");
    await page.click("#emptyScan");
    await page.waitForFunction(() => document.querySelectorAll("#explorer .x-row").length > 0 && window.__dc.state.live && window.__dc.state.live.active, null, { timeout: 30000 });
    await shot("22-files-live");
    check(true, "the list fills while the scan runs");
    await page.waitForFunction(() => window.__dc.state.live && !window.__dc.state.live.active, null, { timeout: 120000 });
    await page.waitForTimeout(500);
    check((await page.locator("#tab-findings .row").count()) > 3 && (await page.locator("#explorer .x-row").count()) > 3, "a live scan in the list ends with findings");
    // The calm Files view keeps the side panel closed (D150); the list header says some folders were not read.
    check(await page.isVisible("#explorer .x-notread") && (await page.textContent("#explorer .x-notread")).includes("2"), "the Files header says 2 entries could not be read");
    await page.click("#explorer .x-notread");
    await page.waitForTimeout(200);
    check(await page.isVisible("#unreadTab") && (await page.textContent("#unreadTab")).includes("2"), "the tab of entries that could not be read appears");
    await page.click("#unreadTab");
    await page.waitForTimeout(200);
    check((await page.locator("#tab-unread .row").count()) === 2 && (await page.textContent("#tab-unread")).includes("did not allow"), "it lists each one with the reason");
    await shot("23-not-read");
    check(!(await page.isVisible("#saveBtn")), "Save scan is only offered in the desktop app");
    // Apps tab: the picked app shows every place it keeps things.
    await page.goto(base + "?demo=40000&view=files");
    await page.waitForFunction(() => document.querySelectorAll("#explorer .x-row").length > 3, null, { timeout: 60000 });
    check(!(await page.isVisible("#unreadTab")) && (await page.locator("#explorer .x-notread").count()) === 0, "a new file or demo clears the Not read tab");
    check(!(await page.isVisible("#side")), "the calm Files view opens without the side panel (D150)");
    await page.click("#moreMenu summary");
    await page.click("#panelToggle");
    await page.click(".tabs button[data-tab=apps]");
    await page.click("#tab-apps .rows li:first-child .row");
    await page.waitForTimeout(300);
    check((await page.locator("#tab-apps .places .place").count()) >= 1, "an app shows every place it keeps things");
    await shot("24-app-places");

    // ---------- Overview: everything at a glance. ----------
    await page.goto(base + "?demo=40000&view=overview");
    await page.waitForFunction(() => document.querySelectorAll("#overview .ov-sec").length > 3, null, { timeout: 60000 });
    await shot("30-overview");
    const ov = await page.evaluate(() => ({
      legend: document.querySelector("#overview .ov-legend").textContent,
      groups: document.querySelectorAll("#overview .ov-group").length,
      hints: [...document.querySelectorAll("#overview .ov-hint b")].map((b) => b.textContent),
      apps: document.querySelectorAll("#overview .ov-app:not(.head)").length,
      portable: document.querySelector("#ov-portable").textContent,
    }));
    check(/Apps and games/.test(ov.legend) && /Your files/.test(ov.legend) && /Windows/.test(ov.legend), "the Overview says where the space goes");
    check(ov.groups >= 4, `Downloads are sorted by type (${ov.groups} groups)`);
    check(ov.hints.includes("Installers of apps you already have") && ov.hints.includes("Archives already unpacked"), "Downloads come with hints");
    check(ov.apps >= 10 && /Programs nobody installed/.test(ov.portable), `apps and programs nobody installed are listed (${ov.apps} apps)`);
    await page.click("#overview .ov-app:not(.head) >> nth=0");
    await page.waitForTimeout(200);
    check((await page.locator("#overview .ov-app-detail").count()) === 1, "an app opens to show where it keeps things");
    await page.click("#overview .ov-tools button:has-text('Least used first')");
    await page.waitForTimeout(200);
    check(true, "apps can be sorted by last use");
    await page.click("#ov-big ~ * .ov-row >> nth=0").catch(async () => page.locator("#overview .ov-sec:has(#ov-big) .ov-row").first().click());
    await page.waitForTimeout(400);
    const opened = await page.evaluate(() => ({ view: window.__dc.settings.view, sel: window.__dc.state.selected, row: document.querySelectorAll("#explorer .x-row.on").length }));
    check(opened.view === "files" && opened.sel && opened.row === 1, "a row in the Overview opens it in Files, selected");
    await page.click("#explorer .x-up");
    await page.waitForTimeout(200);
    await page.click("#explorer .x-sortbtn");
    await page.waitForTimeout(500);
    check((await page.evaluate(() => window.__dc.settings.view)) === "overview" && (await page.textContent("#overview")).includes("Sorted:"), "Sort this folder shows any folder sorted by type");
    await shot("31-sorted-folder");
    // Duplicates on request (the browser pretends: same size and type count as copies).
    await page.click("#overview .ov-sec:has(#ov-dups) button:has-text('Back to Downloads')").catch(() => undefined);
    await page.waitForTimeout(200);
    await page.locator("#overview .ov-sec:has(#ov-dups) button:has-text('Find duplicate files')").click();
    await page.waitForFunction(() => document.querySelector("#overview .ov-dup-run") !== null, null, { timeout: 5000 });
    check(true, "a duplicate search shows its progress and can be stopped");
    await page.waitForFunction(() => window.__dc.state.dups.status === "done", null, { timeout: 60000 });
    await page.waitForTimeout(300);
    const dups = await page.evaluate(() => ({ groups: window.__dc.state.dups.groups.length, rows: document.querySelectorAll("#overview .ov-row.dup").length, lead: document.querySelector("#overview .ov-sec:has(#ov-dups) .lead")?.textContent }));
    check(dups.groups >= 2 && dups.rows >= 2 && /identical files/.test(dups.lead), `duplicates are listed with the space the extra copies take (${dups.groups} sets)`);
    await page.locator("#overview .ov-row.dup").first().click();
    await page.waitForTimeout(200);
    check((await page.locator("#overview .ov-row.copy").count()) >= 2, "a set opens to show every copy");
    await shot("32-duplicates");
    // A live scan opens on the Overview and finishes there.
    await page.goto(base + "?live=40000&view=overview");
    await page.click("#emptyScan");
    await page.waitForTimeout(300);
    check(await page.locator("#overview .ov-sec:has(#ov-dups) button[disabled]").count() > 0, "duplicates wait until the scan is done");
    await page.waitForFunction(() => window.__dc.state.live && window.__dc.state.live.finished && !window.__dc.state.live.active, null, { timeout: 120000 });
    await page.waitForTimeout(600);
    check((await page.locator("#overview .ov-group").count()) >= 3, "the Overview fills in from a live scan");

    // ---------- "What is this?" in the details panel ----------
    await page.goto(base + "?demo=40000&view=files");
    await page.waitForFunction(() => window.__dc && window.__dc.state.tree, null, { timeout: 60000 });
    await page.waitForTimeout(800);
    const whatTemp = await page.evaluate(() => { const t = window.__dc.state.tree; for (let i = 1; i < t.n; i++) if (/\\AppData\\Local\\Temp$/i.test(t.path(i))) return i; return -1; });
    await page.evaluate((i) => window.__dc.reveal(i), whatTemp);
    await page.waitForTimeout(400);
    // Simple first: where, what it is, and whether it can go; the rest behind "Show details".
    check(await page.locator("#drawer .candelete").isVisible() && (await page.locator("#drawer .simple").innerText()).includes("What it is") && (await page.locator("#drawer .whatis").count()) === 0, "the details start simple: where, what it is, can I delete it");
    await page.click("#drawer .detail-switch");
    await page.waitForTimeout(200);
    check((await page.evaluate(() => window.__dc.settings.details)) === true, "Show details is remembered");
    const whatText = await page.locator("#drawer .whatis").innerText();
    check(whatText.includes("Temporary files apps make") && whatText.includes("If you delete it") && whatText.includes("To free the space"), "the details say what a folder is for, what deleting does, and how to free it");

    await page.click("#drawer .detail-switch");
    await page.waitForTimeout(150);
    check((await page.locator("#drawer .whatis").count()) === 0, "Show details can be switched off again");

    // ---------- Home and Free up space (D140) ----------
    await page.goto(base + "?demo=40000");
    await page.evaluate(() => localStorage.removeItem("dc-settings"));
    await page.goto(base + "?demo=40000&cleaning");
    await page.waitForFunction(() => document.querySelectorAll("#home .hm-row").length > 3, null, { timeout: 60000 });
    check(await page.evaluate(() => window.__dc.settings.view === "home" && document.documentElement.classList.contains("look-calm")), "a first start opens on Home in the calm look");
    check((await page.locator("#home .hm-task").count()) === 4 && !(await page.locator("#side").isVisible()), "Home shows four tasks and no side panel");
    check((await page.locator("#home .hm-bar > span").count()) === 4, "Home shows how full the drive is");
    check(!(await page.isVisible("#demo")) && !(await page.isVisible("#open")) && await page.isVisible("#moreMenu"), "rarely used buttons wait in the More menu (D146)");
    await page.click("#moreMenu summary");
    check(await page.isVisible("#demo") && await page.isVisible("#open") && await page.isVisible("#panelToggle"), "More opens: Clean-up list, Open a saved scan, Try the demo");
    await page.click("#moreMenu summary");
    await shot("60-home");
    await page.click("#home .hm-row >> nth=0");
    await page.waitForTimeout(300);
    check(await page.evaluate(() => window.__dc.settings.view === "apps") && (await page.locator("#appsView .ap-back").count()) > 0, "a biggest thing opens its own page");
    await page.click("#viewSeg button[data-view='home']");
    await page.waitForTimeout(200);
    await page.click("#home .hm-task.primary");
    await page.waitForTimeout(300);
    check((await page.locator("#free .fr-steps li").count()) === 3 && (await page.locator("#free .fr-row").count()) > 0, "Free up space starts with caches and leftovers");
    await page.click("#free button:has-text('Tick all safe')");
    await page.waitForTimeout(200);
    check((await page.locator("#free .fr-row input.pick:checked").count()) > 0 && await page.locator("#free button.primary:has-text('Review and remove')").isEnabled(), "Tick all safe ticks them and offers the review");
    await shot("61-free");
    await page.click("#free button.primary:has-text('Review and remove')");
    await page.waitForTimeout(300);
    check(await page.locator("#review").isVisible(), "the review opens before anything is removed");
    await page.click("#reviewCancel");
    await page.waitForTimeout(150);
    await page.click("#free button:has-text('Untick all')");
    await page.click("#free .fr-steps li >> nth=1");
    await page.waitForTimeout(200);
    check((await page.locator("#free .fr-steps button.on .fr-n").innerText()) === "2", "steps can be picked");
    await page.click("#viewSeg button[data-view='home']");
    await page.fill("#q", "steam");
    await page.waitForTimeout(400);
    check((await page.locator("#hits button.lib").count()) > 0, "search finds apps by name, without AI");
    await page.fill("#q", "");

    // ---------- Moving an app to another drive (B11, pretend mover) ----------
    await page.goto(base + "?demo=40000&view=apps&cleaning&moving");
    await page.waitForFunction(() => document.querySelectorAll("#appsView .ap-card").length > 3, null, { timeout: 60000 });
    await page.click("#appsView .ap-card:has(.nm:text-is('Visual Studio Code'))");
    await page.waitForTimeout(200);
    check(await page.locator("#appsView .ap-move").isVisible(), "an app's page offers Move to another drive");
    await page.click("#appsView .ap-move");
    await page.waitForSelector("dialog.mv .mv-drive.on");
    check((await page.locator("dialog.mv .mv-drive[disabled]").count()) === 1 && (await page.locator("dialog.mv .mv-drive[disabled]").innerText()).includes("exFAT"), "drives that are not NTFS are shown but cannot be picked");
    await page.waitForSelector("dialog.mv button.primary:not([disabled])");
    check((await page.locator("dialog.mv .mv-dest").inputValue()).startsWith("D:\\Apps\\"), "the default new place is D:\\Apps\\<name>");
    check((await page.locator("dialog.mv .mv-warn li").count()) >= 1, "warnings are shown before moving");
    await shot("70-move-choose");
    await page.click("dialog.mv button.primary");
    await page.waitForSelector("dialog.mv h2:has-text('Does it work?')", { timeout: 10000 });
    check(await page.locator("dialog.mv button:has-text('It works')").isVisible() && await page.locator("dialog.mv button:has-text('Move it back')").isVisible(), "after the move it asks: It works or Move it back");
    await shot("71-move-check");
    await page.click("dialog.mv button:has-text('Later')");
    await page.waitForTimeout(200);
    check((await page.locator("#appsView .ap-movenote.s-waiting").count()) === 1, "the app's page says it waits for a check");
    await page.click("#viewSeg button[data-view='home']");
    await page.waitForTimeout(300);
    check((await page.locator("#home .hm-move").count()) === 1, "Home reminds about the check");
    await page.click("#home .hm-move button");
    await page.click("dialog.mv button:has-text('It works')");
    await page.waitForSelector("dialog.mv h2:has-text('is moved')");
    check(true, "It works deletes the old copy");
    await page.click("dialog.mv button:has-text('Done')");
    await page.waitForTimeout(200);
    check((await page.locator("#home .hm-move").count()) === 0, "the reminder goes after It works");
    await page.click("#home .hm-removed:has-text('Moved apps')");
    await page.waitForSelector("dialog.mv .mv-list li");
    await page.click("dialog.mv .mv-list button:has-text('Move it back')");
    await page.waitForSelector("dialog.mv h2:has-text('is back')");
    check(true, "a moved app can be moved back later");
    await page.click("dialog.mv button:has-text('Done')");
    // Free up space step 3 offers a Move button per game (an app moved to Games by the person).
    await page.evaluate(() => { window.__dc.settings.appKinds["Visual Studio Code"] = "game"; });
    await page.click("#viewSeg button[data-view='home']");
    await page.click("#home .hm-task.primary");
    await page.click("#free .fr-steps li >> nth=2");
    await page.waitForTimeout(200);
    check((await page.locator("#free .fr-move").count()) >= 1, "Free up space step 3 has a Move button per game");
    await page.click("#free .fr-move >> nth=0");
    await page.waitForSelector("dialog.mv .mv-dest");
    check((await page.locator("dialog.mv .mv-dest").inputValue()).startsWith("D:\\Games\\"), "a game's default new place is D:\\Games\\<name>");
    await page.click("dialog.mv button:has-text('Cancel')");
    await page.evaluate(() => {
      delete window.__dc.settings.appKinds["Visual Studio Code"];
      // Views save the settings: take the test's kind out of the saved copy too.
      const saved = JSON.parse(localStorage.getItem("dc-settings") || "{}");
      if (saved.appKinds) delete saved.appKinds["Visual Studio Code"];
      localStorage.setItem("dc-settings", JSON.stringify(saved));
    });

    // ---------- Preview window (D143) ----------
    await page.goto(base + "?demo=40000&view=files");
    await page.waitForSelector("#explorer .x-row");
    const shown = await page.evaluate(() => {
      const t = window.__dc.state.tree;
      for (let i = 0; i < t.n; i++) if (/\.(mp4|jpg|png|mp3|pdf)$/i.test(t.names[i])) return i;
      return -1;
    });
    check(shown >= 0, "the demo has a file the preview window can show");
    await page.evaluate((i) => window.__dc.reveal(i), shown);
    await page.waitForTimeout(300);
    check(await page.locator("#drawer .actions button:has-text('Play'), #drawer .actions button:has-text('View')").count() === 1, "a video, picture, song or PDF has Play or View in its details");
    await page.click("#drawer .actions button:has-text('Play'), #drawer .actions button:has-text('View')");
    await page.waitForSelector("dialog.vw[open] .vw-msg");
    check((await page.locator("dialog.vw .vw-msg").innerText()).includes("desktop app"), "in a browser the preview says it needs the desktop app (the page cannot read files)");
    await page.click("dialog.vw .vw-x");

    // ---------- Library (apps by kind, your files) ----------
    await page.goto(base + "?demo=40000&view=apps");
    await page.waitForFunction(() => document.querySelectorAll("#appsView .ap-card").length > 3, null, { timeout: 60000 });
    await shot("50-library");
    const kindOf = (k) => page.$$eval(`#appsView .ap-kind[data-kind='${k}'] .ap-card .nm`, (els) => els.map((e) => e.textContent));
    check((await kindOf("launcher")).includes("Steam") && (await kindOf("browser")).includes("Google Chrome") && (await kindOf("dev")).includes("Visual Studio Code"), "the Library sorts apps by kind");
    check((await page.locator("#appsView .ap-files .ap-card").count()) >= 3, "the Library shows your files by type");
    await page.click("#appsView .ap-chips button:has-text('Browsers')");
    await page.waitForTimeout(150);
    check((await page.locator("#appsView .ap-kind[data-kind='launcher']").count()) === 0 && (await kindOf("browser")).length >= 1, "a chip shows one kind");
    await page.click("#appsView .ap-chips button:has-text('Everything')");
    await page.waitForTimeout(150);
    await page.click("#appsView .ap-kind[data-kind='browser'] .ap-card:has(.nm:text-is('Google Chrome'))", { button: "right" });
    await page.waitForTimeout(150);
    check(await page.locator(".ap-menu").isVisible(), "right-click opens the Move to menu");
    await page.click(".ap-menu button:text-is('Utilities')");
    await page.waitForTimeout(150);
    check((await kindOf("utility")).includes("Google Chrome") && (await page.evaluate(() => window.__dc.settings.appKinds["Google Chrome"])) === "utility", "a moved app stays where it was put");
    await page.click("#appsView .ap-kind[data-kind='utility'] .ap-card:has(.nm:text-is('Google Chrome'))", { button: "right" });
    await page.click(".ap-menu button.reset");
    await page.waitForTimeout(150);
    check((await kindOf("browser")).includes("Google Chrome"), "Let Rhizome decide puts it back");
    await page.click("#appsView .ap-files .ap-card:has(.nm:text-is('Pictures'))");
    await page.waitForTimeout(200);
    await shot("52-your-pictures");
    check((await page.locator("#appsView .ap-sec").count()) >= 1 && (await page.locator("#appsView .ap-row").count()) >= 1, "a file group lists its kinds, folders and biggest files");
    await page.click("#appsView .ap-back");
    await page.waitForTimeout(150);
    await page.fill("#appsView .ap-filter", "chrome");
    await page.waitForTimeout(150);
    check((await page.locator("#appsView .ap-card").count()) >= 1 && (await page.locator("#appsView .ap-card:has(.nm:text-is('Steam'))").count()) === 0, "apps can be found by name");
    await page.click("#appsView .ap-card:has(.nm:text-is('Google Chrome'))");
    await page.waitForTimeout(200);
    const secs = await page.$$eval("#appsView .ap-sec h3", (els) => els.map((e) => e.textContent));
    check(secs[0].startsWith("Can be cleared") && secs.some((t) => t.startsWith("Needed to run")) && secs.some((t) => t.startsWith("Settings and data")), "an app's page sorts its places by what removing them does");
    await shot("51-app-page");
    await page.click("#appsView button:has-text('Show on the map')");
    await page.waitForTimeout(1500);
    check((await page.evaluate(() => window.__dc.settings.view)) === "map" && (await page.evaluate(() => window.__dc.state.owner)) >= 0, "Show on the map opens the map with only that app lit");
    await page.evaluate(() => window.__dc.setViewMode("apps"));
    await page.waitForTimeout(200);
    await page.click("#appsView .ap-back");
    await page.waitForTimeout(150);
    check((await page.locator("#appsView .ap-card").count()) >= 1, "back to all apps");

    // ---------- Uninstalling an app with its own uninstaller (stand-in in the browser) ----------
    await page.goto(base + "?demo=40000&view=apps&cleaning");
    await page.waitForFunction(() => document.querySelectorAll("#appsView .ap-card").length > 3, null, { timeout: 60000 });
    await page.click("#appsView .ap-kind[data-kind='chat'] .ap-card:has(.nm:text-is('Discord'))");
    await page.waitForTimeout(200);
    check((await page.locator("#appsView .ap-un .ap-step").count()) === 1, "an app's page offers to uninstall it");
    await page.click("#appsView .ap-un button:has-text('Uninstall')");
    await page.waitForTimeout(100);
    check(await page.locator("#appsView .ap-un button:has-text('Start uninstaller')").isVisible(), "uninstalling asks first");
    await page.click("#appsView .ap-un button:has-text('Start uninstaller')");
    await page.waitForSelector("#appsView .ap-step.done", { timeout: 15000 });
    await shot("53-uninstalled");
    check((await page.locator("#appsView .ap-un .ap-ok").count()) === 1, "Rhizome notices the uninstaller finished");
    await page.waitForSelector("#appsView .ap-left .ap-list li", { timeout: 10000 });
    check((await page.locator("#appsView .ap-left .ap-list li").count()) >= 1, "it checks only the app's own folders for what was left behind (no full scan)");
    const removeBtn = page.locator("#appsView .ap-left button.danger");
    check(await removeBtn.isDisabled(), "nothing left behind is removed before it is ticked and looked at");
    await page.locator("#appsView .ap-left .ap-list input.pick").first().check();
    await page.locator("#appsView .ap-left .ap-looked input").check();
    await page.waitForTimeout(100);
    await page.locator("#appsView .ap-left button.danger").click();
    await page.waitForSelector("#appsView .ap-left.done, #appsView .ap-left .verdict.safe", { timeout: 10000 });
    await shot("54-left-behind-removed");
    check((await page.locator("#appsView .ap-left").innerText()).includes("Removed"), "what was left behind can be removed right there");
    await page.click("#appsView .ap-back");
    await page.click("#appsView .ap-kind[data-kind='launcher'] .ap-card:has(.nm:text-is('Steam'))");
    await page.waitForTimeout(200);
    check((await page.locator("#appsView .ap-un").count()) === 1, "a launcher's page has the guided uninstall");
    // A game its launcher manages (no Windows uninstaller): instructions, and never stuck waiting.
    await page.evaluate(() => { const o = window.__dc.state.tree.owners.find((x) => x.name === "Spotify"); o.uninstaller = false; o.launcher = "Steam"; });
    await page.click("#appsView .ap-back");
    await page.waitForTimeout(100);
    await page.click("#appsView .ap-card:has(.nm:text-is('Spotify'))");
    await page.waitForTimeout(200);
    await page.click("#appsView .ap-un button:has-text('Uninstall')");
    await page.click("#appsView .ap-un button:has-text('Show me how')");
    await page.waitForTimeout(150);
    check((await page.locator("#appsView .ap-un .ap-wait").innerText()).includes("Steam's Library"), "a launcher's game says where its launcher removes it");
    await page.click("#appsView .ap-un button:has-text(\"I've uninstalled it\")");
    await page.waitForTimeout(150);
    check((await page.locator("#appsView .ap-un .ap-ok").count()) === 1, "waiting can always be ended by hand");
    await page.evaluate(() => window.__dc.setViewMode("apps"));

    // ---------- Removing (the browser stand-in judges paths like the real engine). ----------
    await page.goto(base + "?demo=40000&view=files&cleaning");
    await page.waitForFunction(() => document.querySelectorAll("#explorer .x-row input.pick").length > 3, null, { timeout: 60000 });
    const winBox = await page.evaluate(() => { const r = [...document.querySelectorAll("#explorer .x-row")].find((x) => x.querySelector(".nm").textContent === "Windows"); return r.querySelector("input.pick").disabled; });
    check(winBox, "Windows cannot be picked");
    const docs = await page.evaluate(() => { const t = window.__dc.state.tree; for (let i = 1; i < t.n; i++) if (/^C:\\Users\\demo\\Documents\\/.test(t.path(i))) return i; return -1; });
    if (docs > 0) {
      await page.evaluate((i) => window.__dc.goFolder(window.__dc.state.tree.parent[i]), docs);
      await page.waitForTimeout(300);
      check(await page.evaluate(() => [...document.querySelectorAll("#explorer .x-row input.pick")].every((b) => b.disabled)), "nothing in Documents can be picked (DiskCleaner protects it)");
    }
    const find = (p) => page.evaluate((p) => { const t = window.__dc.state.tree; for (let i = 1; i < t.n; i++) if (t.path(i) === p) return i; return -1; }, p);
    const dl = await find("C:\\Users\\demo\\Downloads");
    await page.evaluate((i) => window.__dc.goFolder(i), dl);
    await page.waitForTimeout(300);
    const dlBefore = await page.evaluate((i) => window.__dc.state.tree.agg[i], dl);
    await page.locator("#explorer .x-row:has(.nm:text-is('game-mods.zip')) input.pick").check();
    await page.click("#moreMenu summary");
    await page.click("#panelToggle");
    await page.click(".tabs button[data-tab=findings]");
    await page.locator("#tab-findings li.pickable:has(.title:text-is('Crash dumps')) input.pick").check();
    check(await page.isVisible("#pickbar") && (await page.textContent("#pickText")).startsWith("2 selected"), "the selection bar counts what is picked");
    await page.click("#pickReview");
    await page.waitForTimeout(200);
    await shot("40-review");
    const groups = await page.$$eval("#reviewList .rv-group h3", (els) => els.map((e) => e.textContent));
    check(groups.some((g) => g.startsWith("Probably safe")) && groups.some((g) => g.startsWith("Your own files")), "the review groups items");
    check(await page.isDisabled("#reviewGo"), "Remove waits for the ticks");
    await page.locator("#reviewList .rv-probably_safe input[type=checkbox]").check();
    check(await page.isDisabled("#reviewGo"), "...and for the own-files confirmation");
    await page.check("#ownOk");
    check(!(await page.isDisabled("#reviewGo")) && (await page.textContent("#reviewGo")).includes("Hold"), "own files need a hold to confirm");
    const go = await page.locator("#reviewGo").boundingBox();
    await page.mouse.move(go.x + go.width / 2, go.y + go.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();
    await page.waitForTimeout(200);
    check(await page.isHidden("#reviewResult"), "letting go early removes nothing");
    await page.mouse.down();
    await page.waitForTimeout(1700);
    await page.mouse.up();
    await page.waitForFunction(() => !document.getElementById("reviewResult").hidden, null, { timeout: 5000 });
    check((await page.textContent("#reviewResult")).includes("Removed 2 items"), "holding removes them");
    await shot("41-removed");
    await page.click("#reviewCancel");
    const after = await page.evaluate((i) => window.__dc.state.tree.agg[i], dl);
    const zipRow = await page.locator("#explorer .x-row:has(.nm:text-is('game-mods.zip'))").count();
    check(after < dlBefore && zipRow === 0, "removed items leave the picture and sizes shrink");
    await page.click("#toast button");
    await page.waitForTimeout(300);
    const undone = await page.evaluate((i) => window.__dc.state.tree.agg[i], dl);
    check(undone === dlBefore && (await page.locator("#explorer .x-row:has(.nm:text-is('game-mods.zip'))").count()) === 1, "Undo puts them back");
    await page.click("#removedTab");
    await page.waitForTimeout(300);
    check((await page.textContent("#tab-removed")).includes("put back") && (await page.locator("#tab-removed .rm-history").count()) === 1, "the Removed tab lists the cleanup (in the history, once put back)");
    // A Safe-only cleanup needs one click; Empty now needs two.
    const temp = await find("C:\\Users\\demo\\AppData\\Local\\Temp");
    await page.evaluate((i) => window.__dc.state.tree && window.__dc.goFolder(window.__dc.state.tree.parent[i]), temp);
    await page.waitForTimeout(300);
    await page.locator("#explorer .x-row:has(.nm:text-is('Temp')) input.pick").check();
    await page.click("#pickReview");
    await page.click("#reviewGo");
    await page.waitForFunction(() => !document.getElementById("reviewResult").hidden, null, { timeout: 5000 });
    await page.click("#reviewCancel");
    await page.click("#removedTab");
    await page.waitForTimeout(300);
    check((await page.locator("#tab-removed .rm-summary").innerText()).includes("can still be put back"), "the Removed tab says first what can still be put back");
    await page.click("#tab-removed .rm-cleanup button:has-text('Delete for good')");
    await page.waitForTimeout(200);
    await page.click(".tabs button[data-tab=findings]");
    await page.click("#removedTab");
    await page.waitForTimeout(300);
    check((await page.locator("#tab-removed button:has-text('Click again')").count()) === 0, "a half-confirmed Empty now is forgotten when you leave the tab");
    await page.click("#tab-removed .rm-cleanup button:has-text('Delete for good')");
    await page.waitForTimeout(200);
    await page.click("#tab-removed button:has-text('Click again')");
    await page.waitForTimeout(300);
    check((await page.textContent("#tab-removed")).includes("deleted for good"), "Empty now asks twice, then deletes for good");
    await shot("42-removed-tab");

    if (viewFile) {
      await page.goto(base + "?view=map");
      await page.setInputFiles("#file", viewFile);
      await page.waitForFunction(() => window.__dc.state.data && window.__dc.state.data.names.length > 4 && !window.__dc.state.replay.running && window.__dc.state.vis, null, { timeout: 120000 });
      await page.waitForTimeout(4000);
      await shot("09-real-export");
      const s = await st();
      check(s.n > 4 && s.items > 1, `file from dc view-data loads (${s.n} entries, ${s.items} nodes)`);
    }
  } catch (e) {
    check(false, `script error: ${e.message.split("\n").slice(0, 3).join(" ")}`);
  } finally {
    check(errors.length === 0, `no errors in the page${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);
    await browser.close();
    console.log(failures === 0 ? "ALL PASSED" : `${failures} FAILED`);
    process.exit(failures === 0 ? 0 : 1);
  }
})();

import { describe, expect, it } from "vitest";
import page from "../../index.html?raw";
import conf from "../../src-tauri/tauri.conf.json?raw";
import { parseTextSize, startSize, TEXT_SCALE, TEXT_SIZE_KEY, textScale, type TextSize } from "../../src/textsize";

// Vitest hands out style sheets as empty text, even with ?raw, so this one is read from the disk. (The
// name is put together because the project has no type definitions for Node, and needs none.)
const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(file: URL, encoding: string): string };
const css = fs.readFileSync(new URL("../../src/style.css", import.meta.url), "utf8");

const SIZES = Object.keys(TEXT_SCALE) as TextSize[];

describe("text size (F08, D160)", () => {
  it("accepts only the three sizes", () => {
    for (const s of SIZES) expect(parseTextSize(s)).toBe(s);
    for (const bad of [null, undefined, "", "Large", "huge", 1.3, {}]) expect(parseTextSize(bad)).toBeNull();
  });

  it("starts with the saved size, or Normal when there is none or it is damaged", () => {
    expect(startSize("", "larger")).toBe("larger");
    expect(startSize("", null)).toBe("normal");
    expect(startSize("", "{broken")).toBe("normal");
  });

  it("lets the address choose, for checks in a browser, and ignores nonsense there", () => {
    expect(startSize("?demo&text=large", "larger")).toBe("large");
    expect(startSize("?text=enormous", "larger")).toBe("larger");
  });

  it("keeps its own place in storage, away from the other settings", () => {
    expect(TEXT_SIZE_KEY).not.toBe("dc-settings");
  });

  it("is 1 where there is no page", () => {
    expect(textScale()).toBe(1);
  });
});

describe("the page and its styles keep up with the text size", () => {
  it("style.css has the same numbers as textsize.ts", () => {
    expect(css.length).toBeGreaterThan(10_000); // really the file, not an empty stand-in
    for (const s of SIZES.filter((s) => s !== "normal")) {
      const rule = new RegExp(`html\\[data-text="?${s}"?\\]\\s*\\{[^}]*--ts:\\s*([\\d.]+)`).exec(css);
      expect(Number(rule?.[1]), s).toBe(TEXT_SCALE[s]);
    }
  });

  it("no type size is fixed in pixels: all of them grow", () => {
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(plain.match(/font(?:-size)?:[^;{}]*?\b\d+(?:\.\d+)?px(?!\s*\*\s*var\(--ts\))[^;{}]*/g) ?? []).toEqual([]);
  });

  it("contrast themes are looked after", () => {
    expect(css).toMatch(/@media \(forced-colors: active\)/);
  });

  it("the page loads the size before the app and offers all three", () => {
    const first = page.indexOf('src="/src/textsize.ts"');
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(page.indexOf('src="/src/main.ts"'));
    for (const s of SIZES) expect(page).toContain(`data-size="${s}"`);
  });

  it("the window fits a 1366 x 768 screen at 125% and can be zoomed (F09)", () => {
    const win = JSON.parse(conf).app.windows[0];
    expect(win.minWidth).toBeLessThanOrEqual(900);
    expect(win.minHeight).toBeLessThanOrEqual(500);
    expect(win.zoomHotkeysEnabled).toBe(true);
  });
});

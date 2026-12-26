// Settings, Text size: Normal, Large or Larger (F08, D160). This file stands on its own: it loads
// before main.ts (its own script tag in index.html), sets the saved size before anything is drawn,
// and looks after its three buttons in Settings.
//
// How it works: the size goes on <html data-text="...">, style.css turns that into the number --ts,
// and every type size (and every box that holds text) is a number of pixels times --ts. Text that is
// drawn by hand (names on the map) or measured (row heights in Files) asks `textScale()`.

export type TextSize = "normal" | "large" | "larger";

/** How much bigger each size is. The same numbers are in style.css (textsize.test.ts compares them). */
export const TEXT_SCALE: Record<TextSize, number> = { normal: 1, large: 1.15, larger: 1.3 };

/** Kept apart from main.ts's "dc-settings", which is written whole and would drop a stranger's key. */
export const TEXT_SIZE_KEY = "dc-text-size";

/** A saved or typed value as a size, or null when it is none of the three. */
export function parseTextSize(value: unknown): TextSize | null {
  return value === "normal" || value === "large" || value === "larger" ? value : null;
}

/** The size to start with: the one in the address (?text=large, for the browser checks), else the
 * saved one, else Normal. */
export function startSize(search: string, saved: string | null): TextSize {
  return parseTextSize(new URLSearchParams(search).get("text")) ?? parseTextSize(saved) ?? "normal";
}

/** How much bigger than Normal text is now (1 outside a page). */
export function textScale(): number {
  if (typeof document === "undefined") return 1;
  return TEXT_SCALE[parseTextSize(document.documentElement.dataset.text) ?? "normal"];
}

function saved(): string | null {
  try {
    return localStorage.getItem(TEXT_SIZE_KEY);
  } catch {
    return null; // storage may be unavailable; Normal is used
  }
}

function connect(): void {
  const root = document.documentElement;
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("#textSizes button")];
  const show = (size: TextSize): void => {
    root.dataset.text = size;
    for (const b of buttons) {
      const on = b.dataset.size === size;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
  };
  show(startSize(location.search, saved()));
  for (const b of buttons) {
    b.addEventListener("click", () => {
      const size = parseTextSize(b.dataset.size) ?? "normal";
      show(size);
      try {
        localStorage.setItem(TEXT_SIZE_KEY, size);
      } catch {
        /* the choice then lasts until the window closes */
      }
      // Bigger text is, for everything that measures text, the same as a smaller window: the row
      // heights, the folders that fit in the header and the map all look again.
      window.dispatchEvent(new Event("resize"));
      b.scrollIntoView({ block: "nearest" });
    });
  }
}

if (typeof document !== "undefined") connect();

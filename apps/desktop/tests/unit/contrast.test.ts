import { describe, expect, it } from "vitest";
import { STYLES } from "../../src/graph/style";

/** How bright a colour is to the eye (WCAG 2.2, relative luminance). */
const bright = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [lo, hi] = [bright(a), bright(b)].sort((x, y) => x - y);
  return (hi + 0.05) / (lo + 0.05);
};

describe("the words Can go, Look first and Leave it can be read", () => {
  it("at least 4.5 to 1 on every background, light and dark (WCAG 1.4.3)", () => {
    for (const [name, style] of Object.entries(STYLES)) {
      for (const [mode, p] of Object.entries({ light: style.light, dark: style.dark })) {
        for (const [risk, colour] of Object.entries(p.risk)) {
          for (const on of [p.bg, p.panel, p.panel2]) expect(contrast(colour, on), `${name} ${mode} ${risk} ${colour} on ${on}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

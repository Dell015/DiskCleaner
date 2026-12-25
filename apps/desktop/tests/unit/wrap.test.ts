import { describe, expect, it } from "vitest";
import { lineCount } from "../../src/panels/explorer";
import { labelLines } from "../../src/panels/appnet";

// Every letter 10px wide, a space too: easy to count by hand.
const ten = (s: string): number => s.length * 10;

describe("how many lines a name needs in the Files list (D151)", () => {
  it("is one line when it fits", () => {
    expect(lineCount(ten, "short.txt", 200)).toBe(1);
    expect(lineCount(ten, "", 200)).toBe(1);
  });
  it("wraps at spaces", () => {
    // "aaaa bbbb cccc" is 140px; 100px holds "aaaa bbbb" (90px), then "cccc".
    expect(lineCount(ten, "aaaa bbbb cccc", 100)).toBe(2);
    expect(lineCount(ten, "aaaa bbbb cccc", 50)).toBe(3);
  });
  it("breaks a long word anywhere, as the page does", () => {
    expect(lineCount(ten, "x".repeat(25), 100)).toBe(3);
    expect(lineCount(ten, `ab ${"x".repeat(25)}`, 100)).toBe(4);
  });
  it("never answers less than one line, whatever the room", () => {
    expect(lineCount(ten, "anything", 0)).toBe(1);
  });
});

describe("labels in the app drawing are split, never cut (D151)", () => {
  it("keeps short labels whole", () => {
    expect(labelLines("Steam")).toEqual(["Steam"]);
  });
  it("splits at spaces and keeps every letter", () => {
    const text = "Microsoft Visual Studio Code user data";
    const lines = labelLines(text);
    expect(lines.every((l) => l.length <= 18)).toBe(true);
    expect(lines.join(" ")).toBe(text);
  });
  it("splits a word longer than a line", () => {
    const word = "averyveryverylongfoldername";
    expect(labelLines(word).join("")).toBe(word);
    expect(labelLines(word).every((l) => l.length <= 18)).toBe(true);
  });
});

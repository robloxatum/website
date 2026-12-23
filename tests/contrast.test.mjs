// Text and control colors against every surface they sit on (WCAG 2.1 AA).
// axe can't judge text over gradients (it reports "incomplete"), and most cards
// are gradients, so the design tokens are checked here instead.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/components/ui/styles.ts", import.meta.url), "utf8");
const token = (name) => {
  const hex = css.match(new RegExp(`--color-${name}:\\s*#([0-9a-f]{6})`, "i"))?.[1];
  assert.ok(hex, `--color-${name} is in globals.css`);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
};
const mix = (over, under, a) => over.map((v, i) => v * a + under[i] * (1 - a));
const luminance = (c) => {
  const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const atLeast = (min, fg, bg, what) => assert.ok(ratio(fg, bg) >= min, `${what}: ${ratio(fg, bg).toFixed(2)}:1, needs ${min}:1`);

const SURFACES = ["bg", "bg-2", "surface", "elevated"];

describe("contrast", () => {
  test("text colors are 4.5:1 on every surface", () => {
    for (const fg of ["fg", "fg-2", "fg-3", "ok", "maize"]) for (const bg of SURFACES) atLeast(4.5, token(fg), token(bg), `${fg} on ${bg}`);
    // Red isn't used on `elevated` (4.33:1).
    for (const bg of ["bg", "bg-2", "surface"]) atLeast(4.5, token("bad"), token(bg), `bad on ${bg}`);
    atLeast(4.5, token("navy"), token("maize"), "navy on a maize button");
    atLeast(4.5, token("navy"), token("maize-hover"), "navy on a hovered maize button");
  });

  test("red text on its own 10% tint is 4.5:1; hovering a danger button turns the text white", () => {
    for (const bg of ["bg", "bg-2", "surface"]) atLeast(4.5, token("bad"), mix(token("bad"), token(bg), 0.1), `bad on bad/10 over ${bg}`);
    assert.match(styles, /danger: "[^"]*bg-bad\/10 text-bad hover:bg-bad\/20 hover:text-fg"/);
  });

  test("form field borders are 3:1 against the field and the surfaces around it", () => {
    const alpha = styles.match(/border border-fg-3\/(\d+) bg-bg-2/)?.[1];
    assert.ok(alpha, "field uses a border-fg-3/NN border");
    for (const bg of ["bg", "bg-2", "surface"]) atLeast(3, mix(token("fg-3"), token("bg-2"), alpha / 100), token(bg), `field border on ${bg}`);
  });
});

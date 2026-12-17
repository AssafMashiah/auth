import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../admin/src/tokens.css', import.meta.url), 'utf8');

/** The plain oklch tokens of a theme: name to lightness, chroma and hue. */
function theme(selector: string): Record<string, [number, number, number]> {
  const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\);/g)].map((m) => [m[1], [+m[2], +m[3], +m[4]]]),
  );
}

/** WCAG relative luminance of an oklch colour. */
function luminance([l, c, h]: [number, number, number]): number {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const red = clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S);
  const green = clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S);
  const blue = clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(x: [number, number, number], y: [number, number, number]): number {
  const [high, low] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (high + 0.05) / (low + 0.05);
}

const themes = { light: theme(':root'), dark: theme('.dark') };

describe('design tokens', () => {
  it('names the same colours in both themes', () => {
    expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort());
    expect(Object.keys(themes.light).length).toBeGreaterThan(10);
  });

  for (const [name, tokens] of Object.entries(themes)) {
    for (const text of ['fg', 'muted', 'accent', 'target', 'danger', 'warn', 'ok']) {
      it(`${name}: ${text} text is readable on every surface (WCAG AA)`, () => {
        for (const surface of ['bg', 'surface', 'surface-2']) {
          expect(contrast(tokens[text], tokens[surface]), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      });
    }

    it(`${name}: button text is readable on its fill (WCAG AA)`, () => {
      expect(contrast(tokens['on-accent'], tokens.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['on-danger'], tokens.danger)).toBeGreaterThanOrEqual(4.5);
    });
  }
});

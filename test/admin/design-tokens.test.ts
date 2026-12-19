import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast, theme as themeOf } from '../helpers/contrast';

const css = readFileSync(new URL('../../admin/src/tokens.css', import.meta.url), 'utf8');

const theme = (selector: string) => themeOf(css, selector);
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

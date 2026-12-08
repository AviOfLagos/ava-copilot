import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Every stylesheet closes what it opens. The bundler joins the pages' stylesheets into one file and CSS nesting is
 * valid, so one rule left open does not fail the build: it takes every rule after it as its own, and the pages whose
 * styles come later lose them without an error anywhere.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function stylesheets(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

/** How deep the braces are at the end of a stylesheet, and the lowest they went; comments and strings left out. */
export function braces(css: string): { open: number; lowest: number } {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '');
  let open = 0;
  let lowest = 0;
  for (const character of bare) {
    if (character === '{') open += 1;
    else if (character === '}') open -= 1;
    lowest = Math.min(lowest, open);
  }
  return { open, lowest };
}

describe('the window’s stylesheets', () => {
  const files = stylesheets(root);

  it('finds them', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files.map(file => [relative(root, file), file]))('%s closes every rule it opens', (_name, file) => {
    expect(braces(readFileSync(file, 'utf8'))).toEqual({ open: 0, lowest: 0 });
  });

  it('tells an open rule from a closed one', () => {
    expect(braces('.a { color: red; }\n.b { content: "}"; /* { */ }')).toEqual({ open: 0, lowest: 0 });
    expect(braces('.a { color: red;\n.b { color: blue; }')).toEqual({ open: 1, lowest: 0 });
    expect(braces('.a { color: red; } }')).toEqual({ open: -1, lowest: -1 });
  });
});

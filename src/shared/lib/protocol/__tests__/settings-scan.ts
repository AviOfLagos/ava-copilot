import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { SettingsStoreName } from '../settings-ledger';

/**
 * Finds every place the code names a stored setting, for the ledger test (settings-ledger.test.ts): the keys the
 * extension, the Ava app and Ava Brain read and write, by store. A key passed as a constant is looked up in its file,
 * then in every scanned file; a key built at run time (a chat's own key) is reported with its file instead, and the
 * ledger lists those files in SETTINGS_DYNAMIC.
 */

export interface Found {
  store: SettingsStoreName;
  key: string;
  file: string;
}
export interface Unresolved {
  store: SettingsStoreName;
  expression: string;
  file: string;
}

const CODE = /\.(ts|tsx|mts)$/;
const SKIP_DIR = new Set(['node_modules', '__tests__', 'dist', 'out', '.wxt', 'e2e', 'agent']);

function files(root: string, dir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(join(root, dir));
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) {
      if (!SKIP_DIR.has(name)) out.push(...files(root, path));
    } else if (CODE.test(name) && !name.endsWith('.d.ts') && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

const CONST = /(?:^|\n)\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(['"`])([^'"`$\n]+)\2/g;

function constants(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of text.matchAll(CONST)) map.set(match[1], match[3]);
  return map;
}

interface Rule {
  store: SettingsStoreName;
  /** Top folders, from the repo root. */
  roots: string[];
  /** Each match's group 1 is the key expression. */
  patterns: RegExp[];
  /** A literal key that is not a setting store's (another file format the code reads), never reported. */
  ignore?: (key: string, file: string) => boolean;
}

const RULES: Rule[] = [
  {
    store: 'extension.local',
    roots: ['src'],
    patterns: [
      /createStorage(?:<[^(]*?>)?\(\s*([^,]+?)\s*,/g,
      /chrome\.storage\.local\.get\(\s*([^),]+?)\s*\)/g,
      /chrome\.storage\.local\.set\(\s*\{\s*\[?\s*([^\]:,]+?)\s*\]?\s*:/g,
    ],
    ignore: key => key === 'null',
  },
  {
    store: 'desktop.window',
    roots: ['desktop/src/renderer'],
    patterns: [/\b(?:localStorage|storage)\.(?:getItem|setItem|removeItem)\(\s*([^,)]+?)\s*[,)]/g],
  },
  {
    store: 'desktop.files',
    roots: ['desktop/src/main'],
    patterns: [/['"]([a-z0-9-]+\.json)['"]/g],
    // The update feed's file name, not a file of his
    ignore: key => key === 'latest-mac.json',
  },
  {
    store: 'brain.settings',
    roots: ['companion/src'],
    patterns: [
      /\.(?:setSetting|setting)\(\s*([^,)]+?)\s*[,)]/g,
      /FROM settings WHERE key = ('[^']+')/g,
      /INTO settings \(key, value\) VALUES \(('[^']+')/g,
      /FROM settings WHERE key = \?'\)\.get\(\s*([^,)]+?)\s*\)/g,
    ],
  },
  {
    store: 'brain.files',
    roots: ['companion/src'],
    patterns: [/['"]([a-z0-9-]+\.json)['"]/g],
    // Not his: package manifests, a voice model's own files, an artifact's sidecar, the eve agent's
    ignore: key => ['package.json', 'config.json', 'tokenizer.json', 'meta.json'].includes(key),
  },
];

/** Every key the code names, by store, and the expressions that could not be resolved to one. */
export function scanSettings(repo: string): { found: Found[]; unresolved: Unresolved[] } {
  const found: Found[] = [];
  const unresolved: Unresolved[] = [];
  for (const rule of RULES) {
    const all = rule.roots.flatMap(root => files(repo, root));
    const texts = new Map(all.map(file => [file, readFileSync(join(repo, file), 'utf8')]));
    const global = new Map<string, string>();
    for (const text of texts.values()) for (const [name, value] of constants(text)) global.set(name, value);
    for (const [file, text] of texts) {
      const local = constants(text);
      for (const pattern of rule.patterns) {
        for (const match of text.matchAll(pattern)) {
          const expression = match[1].trim();
          let key: string | undefined;
          const literal = /^(['"`])([^'"`$]+)\1$/.exec(expression);
          if (literal) key = literal[2];
          else if (/^[A-Za-z_$][\w$]*$/.test(expression)) key = local.get(expression) ?? global.get(expression);
          else if (/^[a-z0-9-]+\.json$/.test(expression)) key = expression;
          if (key === undefined) {
            unresolved.push({ store: rule.store, expression, file: relative(repo, join(repo, file)) });
            continue;
          }
          if (rule.ignore?.(key, file)) continue;
          found.push({ store: rule.store, key, file });
        }
      }
    }
  }
  return { found, unresolved };
}

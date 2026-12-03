import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { hostToolEnv } from '../sandbox/process';
import type { ProcessRunner } from '../sandbox/process';
import { htmlToText } from '../workflows/executors';

/**
 * Reads the words of one file he added to his knowledge, with what this Mac already has: plain text as it is, a web
 * page without its markup, Word, RTF and OpenDocument through `textutil`, and PDF through Spotlight's own reader
 * (`mdimport -t`, which reads without touching the index). No package, nothing leaves the Mac.
 */

export const TEXT_EXTENSIONS = ['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.log', '.xml'];
export const HTML_EXTENSIONS = ['.html', '.htm'];
export const TEXTUTIL_EXTENSIONS = ['.doc', '.docx', '.rtf', '.odt', '.webarchive'];
export const PDF_EXTENSIONS = ['.pdf'];
export const READABLE_EXTENSIONS = [...TEXT_EXTENSIONS, ...HTML_EXTENSIONS, ...TEXTUTIL_EXTENSIONS, ...PDF_EXTENSIONS];

// A file larger than this is not read (a book-sized PDF is still under it)
export const FILE_BYTES_MAX = 25 * 1024 * 1024;
// The words kept of one file
export const FILE_CHARS_MAX = 400_000;

export const isReadable = (path: string) => READABLE_EXTENSIONS.includes(extname(path).toLowerCase());

export type FileWords = { ok: true; text: string } | { ok: false; why: string };

/** The words of a file, or a plain sentence saying why not. */
export async function readFileWords(path: string, run: ProcessRunner): Promise<FileWords> {
  const ext = extname(path).toLowerCase();
  try {
    if (TEXT_EXTENSIONS.includes(ext)) return words(await readFile(path, 'utf8'));
    if (HTML_EXTENSIONS.includes(ext)) return words(htmlToText(await readFile(path, 'utf8')));
    if (TEXTUTIL_EXTENSIONS.includes(ext)) {
      const result = await run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', '--', path], {
        env: hostToolEnv(),
        timeoutMs: 60_000,
        maxOutputBytes: FILE_CHARS_MAX * 4,
      });
      if (result.code !== 0) return { ok: false, why: 'macOS could not read this document.' };
      return words(result.stdout);
    }
    if (PDF_EXTENSIONS.includes(ext)) {
      const result = await run('/usr/bin/mdimport', ['-t', '-d3', path], {
        env: hostToolEnv(),
        timeoutMs: 120_000,
        maxOutputBytes: 40_000_000,
      });
      // mdimport writes its report to stderr on some versions, stdout on others
      const text = spotlightText(`${result.stdout}\n${result.stderr}`);
      if (text === null) return { ok: false, why: 'This PDF has no text to read (a scan or a picture?).' };
      return words(text);
    }
    return { ok: false, why: 'Ava cannot read this kind of file yet.' };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: false, why: 'The file is no longer there.' };
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, why: 'macOS did not let Ava read this file.' };
    return { ok: false, why: 'The file could not be read.' };
  }
}

export function words(text: string): FileWords {
  const clean = text
    .replace(/\r\n?/g, '\n')
    .replaceAll('\u0000', '')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, FILE_CHARS_MAX);
  return clean ? { ok: true, text: clean } : { ok: false, why: 'There are no words in it.' };
}

/**
 * The text Spotlight's importer found, from `mdimport -t -d3`'s report: the `kMDItemTextContent = "…";` entry, an
 * old-style property list string (\n, \t, \", \\ and \Uxxxx escapes). Null when there is none.
 */
export function spotlightText(report: string): string | null {
  const key = 'kMDItemTextContent = "';
  const start = report.indexOf(key);
  if (start === -1) return null;
  let out = '';
  for (let i = start + key.length; i < report.length; i++) {
    const char = report[i];
    if (char === '"') return out || null;
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = report[++i];
    if (next === 'n' || next === 'r') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === 'U' || next === 'u') {
      const hex = report.slice(i + 1, i + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      }
    } else if (next !== undefined) out += next;
  }
  return out || null;
}

/**
 * A long text as parts of at most `max` characters, cut at a paragraph (else a line, else a space) so each part reads
 * on its own. At most `parts` parts.
 */
export function splitText(text: string, max = 6000, parts = 70): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max && out.length < parts - 1) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '));
    const at = cut > max / 2 ? cut : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest.slice(0, max));
  return out.filter(Boolean);
}

import { describe, expect, it } from 'vitest';
import {
  appliesLine,
  filesRequest,
  inputRequest,
  revealHidden,
  similarLine,
  versionLine,
} from '../views/skills/add-text';
import type { PickedFile } from '../views/skills/add-text';

// "Add a skill" (docs/skills.md): what each way in sends Ava Brain, and the words around it

const file = (path: string, text = '', size = text.length): PickedFile => ({
  path,
  size,
  text: async () => text,
  bytes: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
});

describe('Add a skill: paste and link', () => {
  it('sends pasted text as it is, and refuses an empty box', () => {
    expect(inputRequest('text', '---\nname: x\n---\nTip.')).toEqual({ from: 'text', text: '---\nname: x\n---\nTip.' });
    expect(() => inputRequest('text', '   ')).toThrow(/Paste the skill/);
  });

  it('takes only an http(s) link', () => {
    expect(inputRequest('url', ' https://github.com/o/r/tree/main/s ')).toEqual({
      from: 'url',
      url: 'https://github.com/o/r/tree/main/s',
      name: '',
    });
    expect(() => inputRequest('url', 'file:///etc/passwd')).toThrow(/https/);
  });
});

describe('Add a skill: files and folders', () => {
  it('sends Markdown with its text and anything else by name only', async () => {
    const request = await filesRequest([
      file('pdf/SKILL.md', '---\nname: pdf\n---\nTip.'),
      file('pdf/scripts/fill.py', 'import os'),
    ]);
    expect(request).toEqual({
      from: 'files',
      files: [{ path: 'pdf/SKILL.md', text: '---\nname: pdf\n---\nTip.' }, { path: 'pdf/scripts/fill.py' }],
    });
  });

  it('sends a zip on its own, as base64', async () => {
    const request = await filesRequest([file('pdf.zip', 'PK')]);
    expect(request).toEqual({ from: 'files', files: [{ path: 'pdf.zip' }], zip: btoa('PK') });
    await expect(filesRequest([file('a.zip', 'PK'), file('b.md', 'x')])).rejects.toThrow(/one .zip/);
  });

  it('says why when there is nothing to read', async () => {
    await expect(filesRequest([])).rejects.toThrow(/Choose/);
    await expect(filesRequest([file('run.sh', 'echo')])).rejects.toThrow(/no Markdown/);
  });
});

describe('Add a skill: words', () => {
  it('says where it loads, why an update is proposed, and shows hidden characters', () => {
    expect(appliesLine({ urls: [], keywords: ['invoice'] })).toBe('Any page, when the task says: invoice');
    expect(
      similarLine({
        id: 'a',
        name: 'acme-invoices',
        score: 0.6,
        reasons: ['same_site', 'similar_purpose'],
        base: 1,
        changed: true,
        sha256: 'x',
        diff: [],
      }),
    ).toMatch(/You already have “acme-invoices”, with the same site and a similar purpose/);
    expect(revealHidden('a​b')).toBe('a⟨U+200B⟩b');
    expect(
      versionLine({ at: Date.UTC(2026, 0, 2), why: 'merge', name: 'n', description: '' }, Date.UTC(2026, 5, 1)),
    ).toMatch(/before new tips were added/);
  });
});

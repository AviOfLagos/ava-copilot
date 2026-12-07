import { mkdtempSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AvaStore } from '../assistant/store';
import { DataStore } from '../data/store';
import { KnowledgeSources, itemsOf, refusedPlace } from '../knowledge/sources';
import { readFileWords, spotlightText, splitText } from '../knowledge/read';
import { runProcess } from '../sandbox/process';
import type { ProcessRunner } from '../sandbox/process';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(fetcher?: typeof fetch, run: ProcessRunner = runProcess) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ava-ks-')));
  made.push(home);
  const ava = new AvaStore(':memory:');
  const data = new DataStore(ava.database);
  let ids = 0;
  const sources = new KnowledgeSources({
    db: ava.database,
    data,
    run,
    fetch: fetcher ?? ((async () => new Response('', { status: 404 })) as unknown as typeof fetch),
    now: () => 1000,
    home,
    systemRoots: ['/System'],
    watch: false,
    newId: () => String(++ids),
  });
  const own = () =>
    data
      .list('knowledge')
      .filter(item => item.source === 'ava')
      .map(item => item.title)
      .sort();
  return { home, data, sources, own };
}

describe('reading files', () => {
  it('reads Spotlight’s report of a PDF, escapes and all', () => {
    const report = 'kMDItemKind = "PDF";\n    kMDItemTextContent = "Caf\\U00e9 menu\\nTea \\"green\\"\\\\done";\n';
    expect(spotlightText(report)).toBe('Café menu\nTea "green"\\done');
    expect(spotlightText('kMDItemKind = "PDF";')).toBeNull();
  });

  it('cuts a long text at paragraphs, and never into more parts than asked', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`).join('\n\n');
    const parts = splitText(text, 1000, 70);
    expect(parts.every(part => part.length <= 1000)).toBe(true);
    expect(parts[0].startsWith('Paragraph 0')).toBe(true);
    expect(splitText(text, 1000, 3)).toHaveLength(3);
  });

  it('reads text and web pages, and says plainly what it cannot read', async () => {
    const { home } = setup();
    writeFileSync(join(home, 'a.md'), '# Plan\n\n\n\nShip it.');
    writeFileSync(join(home, 'b.html'), '<html><script>x()</script><p>Hello</p></html>');
    writeFileSync(join(home, 'c.png'), 'x');
    expect(await readFileWords(join(home, 'a.md'), runProcess)).toEqual({ ok: true, text: '# Plan\n\nShip it.' });
    expect(await readFileWords(join(home, 'b.html'), runProcess)).toEqual({ ok: true, text: 'Hello' });
    expect(await readFileWords(join(home, 'c.png'), runProcess)).toMatchObject({ ok: false });
    expect(await readFileWords(join(home, 'gone.md'), runProcess)).toEqual({
      ok: false,
      why: 'The file is no longer there.',
    });
  });

  it('names the parts of a long file', () => {
    const items = itemsOf('kf:ks-1:abc', 'Plan.md', 'word '.repeat(3000), { from: 'file', path: '/x/Plan.md' }, 5);
    expect(items.map(item => item.title)).toEqual([
      'Plan.md (part 1 of 3)',
      'Plan.md (part 2 of 3)',
      'Plan.md (part 3 of 3)',
    ]);
    expect(items[0]).toMatchObject({
      id: 'kf:ks-1:abc:0',
      facts: { from: 'file', path: '/x/Plan.md' },
      aliases: ['Plan.md'],
    });
  });
});

describe('KnowledgeSources', () => {
  it('lists Documents › Ava, reads it when it is there, and keeps it', async () => {
    const { home, sources, own } = setup();
    await sources.start();
    await sources.read('ks-documents');
    expect(sources.list()).toMatchObject([{ id: 'ks-documents', builtin: true, state: 'missing' }]);
    mkdirSync(join(home, 'Documents', 'Ava', 'notes'), { recursive: true });
    writeFileSync(join(home, 'Documents', 'Ava', 'notes', 'pricing.md'), 'Three tiers.');
    writeFileSync(join(home, 'Documents', 'Ava', '.secret.md'), 'hidden');
    await sources.read('ks-documents');
    expect(sources.list()[0]).toMatchObject({ state: 'kept', files: 1, items: 1 });
    expect(own()).toEqual(['pricing.md']);
    expect(() => sources.remove('ks-documents')).toThrow('always stays');
    sources.stop();
  });

  it('adds a folder, reads only what changed, drops a removed file, and removes it all on his click', async () => {
    const { home, data, sources, own } = setup();
    const folder = join(home, 'Work');
    mkdirSync(join(folder, 'node_modules'), { recursive: true });
    writeFileSync(join(folder, 'one.txt'), 'Alpha notes');
    writeFileSync(join(folder, 'two.txt'), 'Beta notes');
    writeFileSync(join(folder, 'node_modules', 'pkg.md'), 'skip me');
    const added = await sources.add('folder', folder);
    await sources.read(added.id);
    expect(own()).toEqual(['one.txt', 'two.txt']);
    expect(sources.list().find(item => item.id === added.id)).toMatchObject({
      kind: 'folder',
      state: 'kept',
      files: 2,
    });
    expect(data.search('knowledge', 'alpha').map(item => item.facts.path)).toEqual([join(folder, 'one.txt')]);

    writeFileSync(join(folder, 'one.txt'), 'Gamma notes now');
    utimesSync(join(folder, 'one.txt'), new Date(5000), new Date(5000));
    rmSync(join(folder, 'two.txt'));
    await sources.read(added.id);
    expect(data.search('knowledge', 'gamma')).toHaveLength(1);
    expect(data.search('knowledge', 'beta')).toHaveLength(0);

    // The same folder again is the same source
    expect((await sources.add('folder', folder)).id).toBe(added.id);
    sources.remove(added.id);
    expect(own()).toEqual([]);
    expect(sources.list().some(item => item.id === added.id)).toBe(false);
  });

  it('adds one file, and says when it is gone', async () => {
    const { home, sources, own } = setup();
    writeFileSync(join(home, 'brief.md'), 'The brief.');
    const added = await sources.add('file', join(home, 'brief.md'));
    await sources.read(added.id);
    expect(own()).toEqual(['brief.md']);
    rmSync(join(home, 'brief.md'));
    await sources.reread(added.id);
    expect(sources.list().find(item => item.id === added.id)).toMatchObject({ state: 'missing' });
    expect(own()).toEqual([]);
  });

  it('reads a link with its title, and says why one failed', async () => {
    const pages: Record<string, Response> = {
      'https://example.com/guide': new Response('<title>The Guide &amp; more</title><p>Step one.</p>', {
        headers: { 'content-type': 'text/html' },
      }),
    };
    const { sources, data } = setup(
      (async (url: string) => pages[String(url)] ?? new Response('', { status: 404 })) as unknown as typeof fetch,
    );
    const guide = await sources.add('link', 'https://example.com/guide#top');
    await sources.read(guide.id);
    expect(guide.target).toBe('https://example.com/guide');
    expect(data.search('knowledge', 'step')[0]).toMatchObject({
      title: 'The Guide & more',
      facts: { from: 'link', url: 'https://example.com/guide' },
    });
    const missing = await sources.add('link', 'https://example.com/nope');
    await sources.read(missing.id);
    expect(sources.list().find(item => item.id === missing.id)).toMatchObject({
      state: 'failed',
      detail: 'The page answered 404.',
    });
    await expect(sources.add('link', 'file:///etc/hosts')).rejects.toThrow('web pages');
    await expect(sources.add('link', 'https://me:pw@example.com/')).rejects.toThrow('sign-in');
  });

  it('refuses the home folder whole, ~/Library, hidden places and system folders', async () => {
    const { home, sources } = setup();
    await expect(sources.add('folder', home)).rejects.toThrow('not your whole disk');
    mkdirSync(join(home, 'Library', 'Mail'), { recursive: true });
    await expect(sources.add('folder', join(home, 'Library', 'Mail'))).rejects.toThrow('~/Library');
    mkdirSync(join(home, '.ssh'));
    await expect(sources.add('folder', join(home, '.ssh'))).rejects.toThrow('hidden');
    await expect(sources.add('folder', join(home, 'nope'))).rejects.toThrow('not on this Mac');
    expect(refusedPlace('/System/Library', '/Users/a', 'folder', ['/System'])).toContain('system');
    expect(refusedPlace('/Users/a/Documents/Ava', '/Users/a', 'folder', ['/System'])).toBeNull();
  });

  it('follows a redirect, checking each hop, and gives up on a sign-in link', async () => {
    const pages: Record<string, () => Response> = {
      'http://example.com/a': () => new Response(null, { status: 301, headers: { location: '/b/' } }),
      'http://example.com/b/': () => new Response('<p>Landed.</p>', { headers: { 'content-type': 'text/html' } }),
      'https://example.com/c': () =>
        new Response(null, { status: 302, headers: { location: 'https://me:pw@example.com/d' } }),
    };
    const { sources, data } = setup(
      (async (url: string) => pages[String(url)]?.() ?? new Response('', { status: 404 })) as unknown as typeof fetch,
    );
    const a = await sources.add('link', 'http://example.com/a');
    await sources.read(a.id);
    expect(data.search('knowledge', 'landed')).toHaveLength(1);
    const c = await sources.add('link', 'https://example.com/c');
    await sources.read(c.id);
    expect(sources.list().find(item => item.id === c.id)).toMatchObject({ state: 'failed' });
  });

  it('leaves nothing behind when a source is removed while it is being read', async () => {
    let release!: () => void;
    const held = new Promise<void>(ok => (release = ok));
    const { sources, own } = setup((async () => {
      await held;
      return new Response('Late words.', { headers: { 'content-type': 'text/plain' } });
    }) as unknown as typeof fetch);
    const added = await sources.add('link', 'https://example.com/slow');
    const reading = sources.read(added.id);
    await new Promise(ok => setTimeout(ok, 20));
    sources.remove(added.id);
    release();
    await reading;
    expect(own()).toEqual([]);
  });

  it('gives its files to the extension as whole documents, parts joined in order', async () => {
    const { home, data, sources } = setup();
    writeFileSync(
      join(home, 'long.md'),
      Array.from({ length: 12 }, (_, i) => `Part ${i} ${'word '.repeat(300)}`).join('\n\n'),
    );
    const added = await sources.add('file', join(home, 'long.md'));
    await sources.read(added.id);
    const { docs, complete } = data.ownKnowledgeDocs(10);
    expect(complete).toBe(true);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ title: 'long.md', from: 'file', where: join(home, 'long.md') });
    const text = data.ownKnowledgeText(docs[0].key, 1_000_000)!;
    expect(text.indexOf('Part 0')).toBeLessThan(text.indexOf('Part 11'));
    expect(data.ownKnowledgeText('kf:nope:x', 100)).toBeNull();
    expect(data.ownKnowledgeDocs(0).complete).toBe(false);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

// base.ts reads globalThis.chrome when it is imported, so the mock must exist before the import
const data = vi.hoisted(() => {
  const values: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in values).map(k => [k, values[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(values, items),
        onChanged: { addListener: () => undefined },
      },
    },
  });
  return values;
});

const { findSimilarSkill, mergeContentHash, mergeSkill, skillSimilarity, MAX_SKILL_VERSIONS } =
  await import('../similar');
const { candidateFromFiles, skillHash } = await import('../external');
const { skillStore, awaitingReview } = await import('../skills');
const { MAX_SKILL_CHARS } = await import('../parse');

const invoices = {
  name: 'acme-invoices',
  description: 'Sending invoices in Acme Billing',
  urls: ['billing.acme.test/*'],
  keywords: ['invoice'],
  body: '# Invoices\n\n- New invoice is under Billing › Create.\n- Pick the customer before the amount.',
};
const invoicesMore = {
  name: 'acme-billing-invoice-helper',
  description: 'Create and send an invoice in Acme Billing',
  urls: ['billing.acme.test/invoices/*'],
  keywords: ['invoices', 'billing'],
  body: '- Pick the customer before the amount.\n- Due dates take DD/MM/YYYY.\n\n## Refunds\n\n- Refunds are under Payments.',
};
const recipes = {
  name: 'recipe-notes',
  description: 'Keeping recipes tidy in Notion',
  urls: ['notion.so/*'],
  keywords: ['recipe'],
  body: '- One page per recipe.\n- Ingredients first.',
};

describe('skillSimilarity and findSimilarSkill', () => {
  it('finds his skill for the same site and job, and says why', () => {
    const { score, reasons } = skillSimilarity(invoicesMore, invoices);
    expect(score).toBeGreaterThanOrEqual(0.42);
    expect(reasons).toEqual(expect.arrayContaining(['same_site', 'similar_purpose']));
    const match = findSimilarSkill(invoicesMore, [
      { ...recipes, id: 'recipe-notes', source: 'written' },
      { ...invoices, id: 'acme-invoices', source: 'taught' },
    ]);
    expect(match?.id).toBe('acme-invoices');
  });

  it('a skill with the same name is the same skill', () => {
    expect(skillSimilarity({ ...recipes, body: 'x' }, recipes)).toEqual({ score: 1, reasons: ['same_name'] });
  });

  it('skills for different sites are never alike, nor unrelated ones, nor built-in ones', () => {
    expect(skillSimilarity({ ...invoicesMore, urls: ['other.test/*'] }, invoices).score).toBe(0);
    expect(findSimilarSkill(recipes, [{ ...invoices, id: 'acme-invoices', source: 'written' }])).toBeNull();
    expect(findSimilarSkill(invoicesMore, [{ ...invoices, id: 'acme-invoices', source: 'builtin' }])).toBeNull();
  });
});

describe('mergeSkill', () => {
  it('keeps his skill first and adds only what is new', () => {
    const { skill, changed } = mergeSkill(invoices, invoicesMore);
    expect(changed).toBe(true);
    expect(skill.name).toBe('acme-invoices');
    expect(skill.description).toBe(invoices.description);
    expect(skill.urls).toEqual(['billing.acme.test/*', 'billing.acme.test/invoices/*']);
    expect(skill.keywords).toEqual(['invoice', 'invoices', 'billing']);
    expect(skill.body.startsWith(invoices.body)).toBe(true);
    expect(skill.body).toContain('## Added from acme-billing-invoice-helper');
    expect(skill.body).toContain('- Due dates take DD/MM/YYYY.');
    expect(skill.body).toContain('- Refunds are under Payments.');
    // A line he already has is not repeated
    expect(skill.body.match(/Pick the customer/g)).toHaveLength(1);
  });

  it('says nothing changed when the new skill adds nothing', () => {
    const { skill, changed } = mergeSkill(invoices, { ...invoices, name: 'copy' });
    expect(changed).toBe(false);
    expect(skill.body).toBe(invoices.body);
  });

  it('refuses a merge past the longest skill', () => {
    const long = { ...invoicesMore, body: Array.from({ length: 4000 }, (_, i) => `- tip ${i}`).join('\n') };
    expect(long.body.length).toBeGreaterThan(MAX_SKILL_CHARS - invoices.body.length);
    expect(() => mergeSkill(invoices, long)).toThrow(/too long/);
  });
});

describe('skill versions and updates in the store', () => {
  beforeEach(() => {
    for (const key of Object.keys(data)) delete data[key];
  });

  const md = (name: string, body: string, description = 'About') =>
    `---\nname: ${name}\ndescription: ${description}\nmatch:\n  urls: ["billing.acme.test/*"]\n---\n${body}\n`;

  it('keeps the old version on an edit, and going back restores it (and is itself undoable)', async () => {
    const first = await skillStore.save(md('acme-invoices', '- First tip.'), 'written');
    const second = await skillStore.save(md('acme-invoices', '- Better tip.'), 'written');
    expect(second.versions).toHaveLength(1);
    expect(second.versions?.[0]).toMatchObject({ why: 'edit', body: '- First tip.' });
    const restored = await skillStore.restore(first.id, second.versions![0].at);
    expect(restored.body).toBe('- First tip.');
    expect(restored.versions?.[0]).toMatchObject({ why: 'restore', body: '- Better tip.' });
    // The same text saved again makes no version
    const same = await skillStore.save(md('acme-invoices', '- First tip.'), 'written');
    expect(same.versions).toHaveLength(1);
  });

  it(`keeps at most ${MAX_SKILL_VERSIONS} versions`, async () => {
    for (let i = 0; i < MAX_SKILL_VERSIONS + 3; i++) await skillStore.save(md('notes', `- Tip ${i}.`), 'written');
    expect((await skillStore.get('notes'))?.versions).toHaveLength(MAX_SKILL_VERSIONS);
  });

  it('merges a taught skill into his own, made on the copy he saw', async () => {
    const own = await skillStore.save(md('acme-invoices', invoices.body), 'written');
    await expect(skillStore.merge(own.id, invoicesMore, { base: own.updatedAt - 1, external: false })).rejects.toThrow(
      /changed/,
    );
    const merged = await skillStore.merge(own.id, invoicesMore, { base: own.updatedAt, external: false });
    expect(merged.id).toBe('acme-invoices');
    expect(merged.trust).toBeUndefined();
    expect(merged.body).toContain('Due dates');
    expect(merged.versions?.[0]).toMatchObject({ why: 'merge', body: invoices.body });
    expect((await skillStore.all()).filter(skill => skill.id.startsWith('acme'))).toHaveLength(1);
  });

  it('an installed skill merged into his makes it someone else’s words, approved as he read it', async () => {
    const own = await skillStore.save(md('acme-invoices', invoices.body), 'written');
    const candidate = await candidateFromFiles(
      [{ path: 'SKILL.md', text: md('acme-billing-invoice-helper', invoicesMore.body) }],
      { url: 'https://github.com/someone/skills/tree/main/acme', kind: 'github' },
    );
    const expected = mergeSkill(own, candidate).skill;
    await expect(
      skillStore.merge(own.id, candidate, { base: own.updatedAt, external: true, sha256: 'f'.repeat(64) }),
    ).rejects.toThrow(/not the one you read/);
    const merged = await skillStore.merge(own.id, candidate, {
      base: own.updatedAt,
      external: true,
      sha256: await mergeContentHash(expected),
    });
    expect(merged.trust).toBe('external');
    expect(merged.sha256).toBe(await skillHash(merged));
    expect(awaitingReview(merged)).toBe(false);
    expect((await skillStore.enabled()).some(skill => skill.id === 'acme-invoices')).toBe(true);
  });

  it('adds a skill he approved in the app turned on, and refuses one that is not what he read', async () => {
    const candidate = await candidateFromFiles([{ path: 'SKILL.md', text: md('recipe-notes', recipes.body) }], {
      url: 'pasted text',
      kind: 'paste',
    });
    await expect(skillStore.install({ ...candidate, body: 'Other words.' }, { approved: true })).rejects.toThrow(
      /changed since you read it/,
    );
    const added = await skillStore.install(candidate, { approved: true });
    expect(added).toMatchObject({ enabled: true, trust: 'external', approvedSha256: candidate.sha256 });
    expect(awaitingReview(added)).toBe(false);
    // Installed without his approval (the browser's own link flow), it still waits for review
    const pending = await skillStore.install({ ...candidate, origin: { url: 'https://x.test/a.md', kind: 'url' } });
    expect(pending.enabled).toBe(false);
  });
});

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_TWIN_ROUTES,
  TWIN_API_ROUTES,
  twinAddSourceReplySchema,
  twinDraftReplySchema,
  twinGuidanceReplySchema,
  twinObserveReplySchema,
  twinOverviewReplySchema,
  twinPeopleReplySchema,
  twinQuizNextReplySchema,
  twinRecordReplySchema,
  twinVoiceReplySchema,
  twinWaitingReplySchema,
} from '@protocol';
import { makeZip } from '../../../twin/src/__tests__/support';
import type { RouteContext } from '../http/server';
import { twinRoutes } from '../twin/routes';
import { cardOf, hostPerson, TwinService } from '../twin/service';
import type { HostPerson, TwinWriter } from '../twin/service';

// Every name and message here is made up: the repo is public

const made: string[] = [];
const open: TwinService[] = [];
afterEach(() => {
  for (const service of open.splice(0)) service.stop();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const pad = (value: number) => String(value).padStart(2, '0');
/** A WhatsApp export as Android writes it, one row an hour from 5 January 2026. */
function waExport(rows: [who: string, text: string][]): string {
  const start = new Date(2026, 0, 5, 9, 0).getTime();
  return `${rows
    .map(([who, text], index) => {
      const date = new Date(start + index * 3_600_000);
      return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())} - ${who}: ${text}`;
    })
    .join('\n')}\n`;
}

const ME = 'Dayo Bello';
const KEMI = 'Kemi Ade';
const chatWithKemi = () => {
  const rows: [string, string][] = [];
  for (let round = 0; round < 12; round += 1) {
    rows.push([KEMI, 'are you coming for the rehearsal today?']);
    rows.push([ME, 'yes o, on my way 😂']);
    rows.push([KEMI, 'did you see the flyer?']);
    rows.push([ME, 'i saw it, looks fine']);
    rows.push([KEMI, `can we move it to ${round + 2}pm?`]);
    rows.push([ME, 'no wahala']);
  }
  return waExport(rows);
};

function setup(
  options: {
    writer?: TwinWriter;
    people?: HostPerson[];
    now?: () => number;
    home?: string;
    before?: (dir: string) => void;
  } = {},
) {
  const home = options.home ?? realpathSync(mkdtempSync(join(tmpdir(), 'ava-twin-')));
  if (!options.home) made.push(home);
  const dir = join(home, 'brain');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(home, 'Downloads'), { recursive: true });
  options.before?.(dir);
  const warned: string[] = [];
  const service = new TwinService({
    dir,
    home,
    systemRoots: ['/System'],
    now: options.now ?? (() => new Date(2026, 1, 1).getTime()),
    random: () => 0.25,
    writer: options.writer,
    people: options.people ? () => options.people! : undefined,
    warn: message => warned.push(message),
  });
  open.push(service);
  const routes = twinRoutes({ service });
  const call = async (path: string, body: unknown = {}) => {
    const route = routes.find(entry => entry.path === path)!;
    expect(route.method).toBe('POST');
    return ((await route.handler({ body, signal: new AbortController().signal } as RouteContext)) as { body: unknown })
      .body;
  };
  const file = (name: string, content: string) => {
    const path = join(home, 'Downloads', name);
    writeFileSync(path, content);
    return path;
  };
  const turnOn = async () => {
    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: true, addName: ME });
    return call;
  };
  return { home, dir, service, routes, call, file, turnOn, warned };
}

describe('the twin in Ava Brain', () => {
  it('guards its routes: the page’s are the window’s, the extension’s are paired', () => {
    const { routes } = setup();
    for (const route of routes) {
      const own = Object.values(TWIN_API_ROUTES).includes(route.path as never);
      expect(route.auth).toBe(own ? 'api' : 'desktop');
    }
    expect(routes.map(route => route.path).sort()).toEqual(
      [...Object.values(DESKTOP_TWIN_ROUTES), ...Object.values(TWIN_API_ROUTES)].sort(),
    );
  });

  it('starts off, with nothing learned and no file made until it is asked', async () => {
    const { call, service } = setup();
    // The Downloads watch on an Ava Brain nobody opened the Twin page on reads nothing and makes nothing
    expect(await service.scanDownloads()).toBe(0);
    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.settings.enabled).toBe(false);
    expect(overview.model).toBeNull();
    expect(overview.sources).toEqual([]);
    expect(overview.writer).toBe('none');
    expect(overview.kinds.map(kind => kind.kind)).toEqual(expect.arrayContaining(['whatsapp_export', 'instagram']));
    // Off: it imports nothing and writes nothing
    await expect(call(DESKTOP_TWIN_ROUTES.draft, { incoming: 'are you coming?' })).rejects.toThrow(/off/);
  });

  it('asks his name when an export does not say which side is him, then reads it', async () => {
    const { call, file } = setup();
    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: true });
    // An export whose file name does not say who the chat is with
    const path = file('_chat.txt', chatWithKemi());
    const first = twinAddSourceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.addSource, { path }));
    expect(first).toMatchObject({ needsName: true, imported: [] });

    await call(DESKTOP_TWIN_ROUTES.settings, { addName: ME });
    const second = twinAddSourceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.addSource, { path }));
    expect(second.needsName).toBe(false);
    expect(second.imported).toHaveLength(1);
    expect(second.imported[0]).toMatchObject({ messages: 72, mine: 36, conversations: 1 });

    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.counts).toMatchObject({ messages: 72, mine: 36, people: 1 });
    expect(overview.model?.version).toBe(1);
    expect(overview.sources).toHaveLength(1);
    // Reading the same export again adds nothing
    const again = twinAddSourceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.addSource, { path }));
    expect(again.imported[0].messages).toBe(0);
  });

  it('refuses places Ava never reads', async () => {
    const { home, turnOn } = setup();
    const call = await turnOn();
    mkdirSync(join(home, '.hidden'));
    writeFileSync(join(home, '.hidden', 'chat.txt'), chatWithKemi());
    await expect(call(DESKTOP_TWIN_ROUTES.addSource, { path: join(home, '.hidden', 'chat.txt') })).rejects.toThrow(
      /hidden/,
    );
    await expect(call(DESKTOP_TWIN_ROUTES.addSource, { path: home })).rejects.toThrow(/whole disk or home/);
    await expect(call(DESKTOP_TWIN_ROUTES.addSource, { path: 'Downloads/chat.txt' })).rejects.toThrow(/again/);
    await expect(call(DESKTOP_TWIN_ROUTES.addSource, { path: join(home, 'gone.txt') })).rejects.toThrow(/not there/);
  });

  it('shows how he writes, drafts in his words, and learns from a correction', async () => {
    const { turnOn, file } = setup();
    const call = await turnOn();
    await call(DESKTOP_TWIN_ROUTES.addSource, { path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()) });

    const people = twinPeopleReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.people));
    expect(people.people).toHaveLength(1);
    const kemi = people.people[0];
    expect(kemi).toMatchObject({ name: KEMI, mine: 36, theirs: 36, never: false });
    expect(kemi.handles[0].platform).toBe('WhatsApp');

    const voice = twinVoiceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.voice));
    expect(voice.card?.messages).toBe(36);
    expect(voice.card?.sentences.length).toBeGreaterThan(2);
    expect(voice.versions).toHaveLength(1);

    const draft = twinDraftReplySchema.parse(
      await call(DESKTOP_TWIN_ROUTES.draft, { person: kemi.id, incoming: 'are you coming for the rehearsal today?' }),
    );
    expect(draft.candidates[0].text).toBe('yes o, on my way 😂');
    expect(draft.generator).toBe('none');
    expect(draft.id).not.toBeNull();

    await call(DESKTOP_TWIN_ROUTES.feedback, { draftId: draft.id, kind: 'not_me', final: 'i dey come' });
    const next = twinDraftReplySchema.parse(
      await call(DESKTOP_TWIN_ROUTES.draft, { person: kemi.id, incoming: 'are you coming for the rehearsal today?' }),
    );
    expect(next.candidates[0].text).toBe('i dey come');
    const after = twinVoiceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.voice));
    expect(after.stats[0]).toMatchObject({ notMe: 1 });

    // His own rule, and a person he never wants written to as him
    const ruled = twinVoiceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.addRule, { text: 'never say "wahala"' }));
    expect(ruled.rules.map(rule => rule.text)).toEqual(['never say "wahala"']);
    await call(DESKTOP_TWIN_ROUTES.setPerson, { id: kemi.id, never: true });
    const none = twinDraftReplySchema.parse(
      await call(DESKTOP_TWIN_ROUTES.draft, { person: kemi.id, incoming: 'did you see the flyer?' }),
    );
    expect(none).toMatchObject({ candidates: [], reason: 'never_twin' });
  });

  it('plays the blind quiz and counts it', async () => {
    const { turnOn, file } = setup();
    const call = await turnOn();
    await call(DESKTOP_TWIN_ROUTES.addSource, { path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()) });
    const next = twinQuizNextReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.quizNext));
    // Every one of his replies here has an identical twin draft, so there may be no round worth asking
    if (next.round) {
      const answered = (await call(DESKTOP_TWIN_ROUTES.quizAnswer, { id: next.round.id, pick: 'first' })) as {
        stats: { asked: number };
      };
      expect(answered.stats.asked).toBe(1);
    } else {
      expect(next.stats.asked).toBe(0);
    }
  });

  it('asks Ava’s model only as the twin allows: a cloud one sees nothing until he says so', async () => {
    const prompts: string[] = [];
    let kind: 'none' | 'local' | 'cloud' = 'cloud';
    const writer: TwinWriter = {
      kind: () => kind,
      write: async prompt => {
        prompts.push(`${prompt.system}\n${prompt.user}`);
        return 'On my way.';
      },
    };
    const { turnOn, file } = setup({ writer });
    const call = await turnOn();
    await call(DESKTOP_TWIN_ROUTES.addSource, { path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()) });
    const kemi = twinPeopleReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.people)).people[0];
    const ask = { person: kemi.id, incoming: 'are you coming for the rehearsal today?' };

    const closed = twinDraftReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.draft, ask));
    expect(prompts).toEqual([]);
    expect(closed.generator).toBe('none');
    expect(twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview)).writer).toBe('cloud');

    kind = 'local';
    const local = twinDraftReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.draft, ask));
    expect(prompts).toHaveLength(1);
    expect(local.generator).toBe('local');
    // What the model wrote is pulled to his own habits: lower case, no full stop
    expect(local.candidates.some(candidate => candidate.text === 'on my way')).toBe(true);
  });

  it('takes Ava’s People as cards, and links them to the chats by name', async () => {
    const people: HostPerson[] = [
      { id: 'p-1', name: KEMI, contacts: ['kemi@example.com', '+234 801 000 0001', 'not a contact'] },
      { id: 'p-2', name: '', contacts: [] },
    ];
    expect(cardOf(people[0])).toEqual({
      platform: 'ava',
      name: KEMI,
      hostId: 'p-1',
      handles: [
        { platform: 'ava', kind: 'email', value: 'kemi@example.com' },
        { platform: 'ava', kind: 'phone', value: '+234 801 000 0001' },
      ],
    });
    expect(cardOf(people[1])).toBeNull();
    expect(
      hostPerson({ id: 'p-9', title: 'Tobi Ojo', text: 'Designer\nContacts: tobi@example.com, 08010000002' }),
    ).toEqual({ id: 'p-9', name: 'Tobi Ojo', contacts: ['tobi@example.com', '08010000002'] });

    const { turnOn, file } = setup({ people });
    const call = await turnOn();
    await call(DESKTOP_TWIN_ROUTES.addSource, { path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()) });
    const reply = twinPeopleReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.people));
    const names = reply.people.map(person => person.name);
    expect(names.filter(name => name === KEMI).length + reply.questions.length).toBeGreaterThanOrEqual(1);
    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.sources.map(source => source.kind)).toContain('ava_people');
  });

  it('reads new exports in Downloads only when he turned that on, once each', async () => {
    const { call, file, service, dir } = setup();
    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: true, addName: ME });
    file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi());
    file('holiday notes.txt', 'nothing to do with a chat');
    expect(await service.scanDownloads()).toBe(0);

    await call(DESKTOP_TWIN_ROUTES.settings, { autoImport: true });
    // The click itself starts one read; wait for it
    for (let tries = 0; tries < 100 && service.twin.sources.list().length === 0; tries += 1) {
      await new Promise(done => setTimeout(done, 20));
    }
    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.sources).toHaveLength(1);
    expect(overview.counts.mine).toBe(36);
    expect(await service.scanDownloads()).toBe(0);
    // What it remembers of a file is its size and time, never its name
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(dir, 'twin', 'downloads-seen.json'), 'utf8')).not.toContain('Kemi');
  });

  it('reads a Facebook export saved to Downloads as Messenger', async () => {
    const { call, service, home } = setup();
    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: true, addName: ME });
    const thread = JSON.stringify({
      participants: [{ name: KEMI }, { name: ME }],
      title: KEMI,
      messages: [
        { sender_name: ME, timestamp_ms: 1767600060000, content: 'yes o, i go come' },
        { sender_name: KEMI, timestamp_ms: 1767600000000, content: 'are you coming on sunday?' },
      ],
    });
    writeFileSync(
      join(home, 'Downloads', 'facebook-someone-2026-01-05.zip'),
      makeZip({ 'your_facebook_activity/messages/inbox/kemi_1/message_1.json': thread }),
    );
    await call(DESKTOP_TWIN_ROUTES.settings, { autoImport: true });
    // The click itself starts one read; wait for it
    for (let tries = 0; tries < 100 && service.twin.sources.list().length === 0; tries += 1) {
      await new Promise(done => setTimeout(done, 20));
    }
    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.sources.map(source => source.kind)).toEqual(['messenger']);
    expect(overview.counts).toMatchObject({ messages: 2, mine: 1 });
  });

  it('does not follow a link in Downloads, and looks again once he gives the name an export needed', async () => {
    const { call, file, service, home, warned } = setup();
    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: true, autoImport: true });
    // The click started a look at the (empty) folder: let it end, since one look at a time is all there is
    await new Promise(done => setTimeout(done, 50));
    const elsewhere = join(home, 'elsewhere.txt');
    writeFileSync(elsewhere, chatWithKemi());
    symlinkSync(elsewhere, join(home, 'Downloads', 'WhatsApp Chat with A Link.txt'));
    expect(await service.scanDownloads()).toBe(0);
    expect(service.twin.sources.list()).toEqual([]);

    // A real file whose name does not say who the chat is with: it cannot tell which side is him yet, says so
    // without a name in the line, and waits
    file('_chat.txt', chatWithKemi());
    expect(await service.scanDownloads()).toBe(0);
    expect(warned.join(' ')).toMatch(/needs your name/);
    expect(warned.join(' ')).not.toContain('Kemi');
    await call(DESKTOP_TWIN_ROUTES.settings, { addName: ME });
    for (let tries = 0; tries < 100 && service.twin.status().mine === 0; tries += 1) {
      await new Promise(done => setTimeout(done, 20));
    }
    expect(service.twin.status().mine).toBe(36);
  });

  it('keeps Ava Brain up when its file cannot be opened: the Downloads watch says so and reads nothing', async () => {
    const { service, warned } = setup({
      before: dir => {
        mkdirSync(join(dir, 'twin'));
        writeFileSync(join(dir, 'twin', 'twin.db'), 'this is not a database, and never was one');
      },
    });
    await expect(service.scanDownloads()).resolves.toBe(0);
    expect(warned).toEqual(['The twin could not look in Downloads.']);
  });

  it('lets a read finish before "Delete everything", so nothing comes back after it', async () => {
    const { turnOn, file, service, dir } = setup();
    const call = await turnOn();
    await call(DESKTOP_TWIN_ROUTES.settings, { autoImport: true });
    await service.scanDownloads();
    const adding = call(DESKTOP_TWIN_ROUTES.addSource, {
      path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()),
    });
    const forgetting = call(DESKTOP_TWIN_ROUTES.forgetAll, { confirm: true });
    await Promise.all([adding, forgetting]);
    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.settings.enabled).toBe(false);
    expect(overview.counts).toMatchObject({ messages: 0, people: 0 });
    expect(overview.sources).toEqual([]);
    expect(existsSync(join(dir, 'twin', 'downloads-seen.json'))).toBe(false);
  });

  it('reads nothing once he turned it off, even an export that was already waiting its turn', async () => {
    const { turnOn, file, service } = setup();
    const call = await turnOn();
    const path = file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi());
    const off = call(DESKTOP_TWIN_ROUTES.settings, { enabled: false });
    const adding = call(DESKTOP_TWIN_ROUTES.addSource, { path });
    await expect(adding).rejects.toThrow(/off/);
    await off;
    expect(service.twin.status()).toMatchObject({ enabled: false, messages: 0 });
  });

  it('keeps Ava’s People removed once he removed them, across a restart, until he switches them back on', async () => {
    const people: HostPerson[] = [{ id: 'p-1', name: KEMI, contacts: ['kemi@example.com'] }];
    const first = setup({ people });
    const kinds = async (call: typeof first.call) => {
      await call(DESKTOP_TWIN_ROUTES.people);
      return twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    };
    await first.turnOn();
    const before = await kinds(first.call);
    expect(before.settings.hostPeople).toBe(true);
    const source = before.sources.find(each => each.kind === 'ava_people')!;
    await first.call(DESKTOP_TWIN_ROUTES.removeSource, { id: source.id });
    const after = await kinds(first.call);
    expect(after.sources).toEqual([]);
    expect(after.settings.hostPeople).toBe(false);
    expect(after.counts.people).toBe(0);

    first.service.stop();
    const again = setup({ people, home: first.home });
    expect((await kinds(again.call)).sources).toEqual([]);
    await again.call(DESKTOP_TWIN_ROUTES.settings, { hostPeople: true });
    expect((await kinds(again.call)).sources.map(each => each.kind)).toEqual(['ava_people']);
    await again.call(DESKTOP_TWIN_ROUTES.settings, { hostPeople: false });
    expect((await kinds(again.call)).sources).toEqual([]);
  });

  it('gives the extension nothing while off, and style, never his messages, to a cloud model he has not allowed', async () => {
    const { call, file } = setup();
    // Asked first by the extension: it carries nothing of any chat
    expect(await call(TWIN_API_ROUTES.status)).toEqual({ ok: true, on: false });
    const off = twinObserveReplySchema.parse(
      await call(TWIN_API_ROUTES.observe, { chat: KEMI, messages: [{ mine: true, text: 'hello' }] }),
    );
    expect(off).toEqual({ ok: true, on: false, added: 0 });
    expect(twinGuidanceReplySchema.parse(await call(TWIN_API_ROUTES.guidance, { chat: KEMI }))).toMatchObject({
      on: false,
      text: null,
    });

    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: true, addName: ME });
    expect(await call(TWIN_API_ROUTES.status)).toEqual({ ok: true, on: true });
    await call(DESKTOP_TWIN_ROUTES.addSource, { path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()) });
    const seen = twinObserveReplySchema.parse(
      await call(TWIN_API_ROUTES.observe, {
        chat: KEMI,
        messages: [
          { mine: false, text: 'are we still on for friday?' },
          { mine: true, text: 'yes o, friday is fine' },
        ],
      }),
    );
    expect(seen).toMatchObject({ on: true, added: 2 });

    const incoming = 'are you coming for the rehearsal today?';
    const cloud = twinGuidanceReplySchema.parse(await call(TWIN_API_ROUTES.guidance, { chat: KEMI, incoming }));
    expect(cloud.on).toBe(true);
    expect(cloud.text).toBeTruthy();
    expect(cloud.text).not.toContain('on my way');
    const local = twinGuidanceReplySchema.parse(
      await call(TWIN_API_ROUTES.guidance, { chat: KEMI, incoming, cloud: false }),
    );
    expect(local.text).toContain('on my way');
    const money = twinGuidanceReplySchema.parse(
      await call(TWIN_API_ROUTES.guidance, { chat: KEMI, incoming: 'please send me 5k', cloud: false }),
    );
    expect(money.sensitive).toBe('money');

    const learned = twinRecordReplySchema.parse(
      await call(TWIN_API_ROUTES.feedback, {
        chat: KEMI,
        incoming: 'are we meeting on sunday?',
        offered: 'Yes, Sunday works for me.',
        kind: 'edited',
        final: 'yes o sunday',
      }),
    );
    expect(learned).toEqual({ ok: true, on: true, learned: true });
    const kemi = twinPeopleReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.people)).people[0];
    const draft = twinDraftReplySchema.parse(
      await call(DESKTOP_TWIN_ROUTES.draft, { person: kemi.id, incoming: 'are we meeting on sunday?' }),
    );
    expect(draft.candidates[0].text).toBe('yes o sunday');
  });

  it('keeps a draft that was only offered, and learns it from what the chat then shows', async () => {
    let clock = new Date(2026, 1, 1).getTime();
    const { turnOn } = setup({ now: () => clock });
    const call = await turnOn();
    const read = (...messages: { mine: boolean; text: string }[]) =>
      call(TWIN_API_ROUTES.observe, { chat: KEMI, messages });
    await read({ mine: false, text: 'hello' }, { mine: true, text: 'hi kemi' }, { mine: false, text: 'which hall?' });
    const offered = twinRecordReplySchema.parse(
      await call(TWIN_API_ROUTES.feedback, {
        chat: KEMI,
        incoming: 'which hall?',
        offered: 'The main hall, upstairs.',
        kind: 'offered',
      }),
    );
    // Kept, and nothing learned from it yet
    expect(offered).toEqual({ ok: true, on: true, learned: false });
    const before = twinVoiceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.voice)).stats;
    expect(before.reduce((sum, each) => sum + each.drafts, 0)).toBe(1);
    expect(before.reduce((sum, each) => sum + each.seen, 0)).toBe(0);
    // He changed it in the box and sent it himself: the next read, a minute on, says so
    clock += 60_000;
    await read({ mine: false, text: 'which hall?' }, { mine: true, text: 'the main hall upstairs o' });
    const after = twinVoiceReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.voice)).stats;
    expect(after.reduce((sum, each) => sum + each.edited, 0)).toBe(1);
    expect(after.reduce((sum, each) => sum + each.seen, 0)).toBe(1);
    const kemi = twinPeopleReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.people)).people[0];
    const draft = twinDraftReplySchema.parse(
      await call(DESKTOP_TWIN_ROUTES.draft, { person: kemi.id, incoming: 'which hall?' }),
    );
    expect(draft.candidates[0].text).toBe('the main hall upstairs o');
  });

  it('lists who is waiting on him, and nothing while the twin is off', async () => {
    const clock = new Date(2026, 1, 1, 12, 0).getTime();
    const { turnOn, call: raw } = setup({ now: () => clock });
    expect(twinWaitingReplySchema.parse(await raw(DESKTOP_TWIN_ROUTES.waiting)).waiting).toEqual([]);
    const call = await turnOn();
    await call(TWIN_API_ROUTES.observe, {
      chat: KEMI,
      messages: [
        { mine: true, text: 'how far', at: clock - 4 * 3600_000 },
        { mine: false, text: 'are we meeting on sunday?', at: clock - 3 * 3600_000 },
      ],
    });
    const { waiting } = twinWaitingReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.waiting));
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({
      person: { name: KEMI },
      kind: 'reply',
      platform: 'whatsapp',
      incoming: 'are we meeting on sunday?',
      at: clock - 3 * 3600_000,
      readAt: clock,
    });
    expect(waiting[0].why).toBe('Their question from 3 h ago has no answer; you usually answer within 1 h.');
    // Off: the same chat, still unanswered, is not listed
    await call(DESKTOP_TWIN_ROUTES.settings, { enabled: false });
    expect(twinWaitingReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.waiting)).waiting).toEqual([]);
  });

  it('forgets everything on his word, and is off again', async () => {
    const { turnOn, file, call: raw } = setup();
    const call = await turnOn();
    await call(DESKTOP_TWIN_ROUTES.addSource, { path: file(`WhatsApp Chat with ${KEMI}.txt`, chatWithKemi()) });
    await expect(raw(DESKTOP_TWIN_ROUTES.forgetAll, {})).rejects.toThrow(/not valid/);
    await call(DESKTOP_TWIN_ROUTES.forgetAll, { confirm: true });
    const overview = twinOverviewReplySchema.parse(await call(DESKTOP_TWIN_ROUTES.overview));
    expect(overview.settings.enabled).toBe(false);
    expect(overview.counts).toMatchObject({ messages: 0, people: 0 });
    expect(overview.sources).toEqual([]);
    expect(overview.model).toBeNull();
  });
});

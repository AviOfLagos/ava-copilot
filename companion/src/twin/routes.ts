import {
  DESKTOP_TWIN_ROUTES,
  TWIN_API_ROUTES,
  TWIN_PEOPLE_SHOWN,
  TWIN_WAITING_SHOWN,
  twinActivateRequestSchema,
  twinAddRuleRequestSchema,
  twinAddSourceRequestSchema,
  twinAnswerRequestSchema,
  twinCloudSourceRequestSchema,
  twinDraftRequestSchema,
  twinFeedbackRequestSchema,
  twinForgetAllRequestSchema,
  twinGuidanceRequestSchema,
  twinObserveRequestSchema,
  twinPeopleRequestSchema,
  twinQuizAnswerRequestSchema,
  twinQuizNextRequestSchema,
  twinRecordRequestSchema,
  twinRemoveRuleRequestSchema,
  twinSetPersonRequestSchema,
  twinSettingsRequestSchema,
  twinSourceRequestSchema,
  twinVoiceRequestSchema,
} from '@protocol';
import type {
  TwinAddSourceReply,
  TwinDraftReply,
  TwinOverview,
  TwinPersonView,
  TwinQuizStats,
  TwinSourceView,
  TwinVoiceReply,
  TwinWaitingReply,
} from '@protocol';
import { ruleWords, TwinError } from '@twin';
import type { PersonView, QuizStats, SourceView } from '@twin';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route, RouteResult } from '../http/server';
import type { TwinService } from './service';

/**
 * The twin's routes (docs/twin/api.md, "Ava Brain"). The Twin page in the Ava window uses the 'desktop' ones: what
 * he imports, answers, corrects and deletes there is his own click in his own window. The extension uses the four
 * 'api' ones: `status` first, which carries nothing of any chat, so that nothing is sent while the twin is off;
 * the other three answer `on: false` and nothing else while it is.
 */

function parse<T>(
  schema: { safeParse: (body: unknown) => { success: true; data: T } | { success: false } },
  body: unknown,
): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

/** The twin's own errors, as Ava Brain's: each already is a plain sentence with no name or message in it. */
async function plainly(run: () => Promise<RouteResult> | RouteResult): Promise<RouteResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TwinError) fail(error.code === 'not_found' ? 'not_found' : 'invalid', error.message);
    throw error;
  }
}

const PLATFORM_NAMES: Record<string, string> = {
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  messenger: 'Messenger',
  telegram: 'Telegram',
  contacts: 'Contacts',
  ava: 'Ava',
};
export const platformName = (platform: string) =>
  PLATFORM_NAMES[platform] ?? platform.charAt(0).toUpperCase() + platform.slice(1);

export function personView(person: PersonView): TwinPersonView {
  return {
    id: person.id,
    name: person.name,
    group: person.group,
    groupBy: person.groupBy,
    never: person.never,
    covered: person.covered,
    handles: person.handles.map(handle => ({
      platform: platformName(handle.platform),
      kind: handle.kind,
      display: handle.display,
    })),
    mine: person.mine,
    theirs: person.theirs,
    lastAt: person.lastAt,
  };
}

export function sourceView(source: SourceView): TwinSourceView {
  return {
    id: source.id,
    kind: source.kind,
    label: source.label,
    status: source.status,
    cloud: source.cloud,
    addedAt: source.addedAt,
    readAt: source.readAt,
    error: source.error,
    conversations: source.conversations,
    messages: source.messages,
    mine: source.mine,
  };
}

const quizView = (stats: QuizStats): TwinQuizStats => ({
  asked: stats.asked,
  fooled: stats.fooled,
  rate: stats.rate,
  low: stats.low,
  high: stats.high,
});

export function twinRoutes(deps: { service: TwinService }): Route[] {
  const { service } = deps;
  const desktop = (path: string, name: string, handler: Route['handler']): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    handler: context => plainly(() => handler(context)),
  });
  const api = (path: string, name: string, handler: Route['handler']): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'api',
    rate: 'desktop',
    maxBodyBytes: 2_000_000,
    handler: context => plainly(() => handler(context)),
  });

  const overview = (): TwinOverview => {
    const twin = service.twin;
    const status = twin.status();
    return {
      ok: true,
      settings: twin.settings.get(),
      counts: {
        messages: status.messages,
        mine: status.mine,
        people: status.people,
        questions: status.questions,
        pairs: status.pairs,
      },
      model: status.model,
      quiz: quizView(twin.quiz.stats()),
      sources: twin.sources.list().map(sourceView),
      kinds: twin.sources.kinds(),
      writer: service.writer(),
    };
  };
  /** Everything on the page but the switch itself needs the twin on: off means it learns and writes nothing. */
  const needOn = () => {
    if (!service.on()) fail('invalid', 'The twin is off. Turn it on first.');
  };
  const voice = (scope: string): TwinVoiceReply => {
    const twin = service.twin;
    const found = twin.voice.card(scope);
    return {
      ok: true,
      scope,
      card: found ? { sentences: found.sentences, messages: found.card.messages, basis: found.card.basis } : null,
      rules: twin.voice.rules().map(rule => ({ id: rule.id, scope: rule.scope, text: rule.text })),
      versions: twin.voice.versions().map(model => ({
        version: model.version,
        builtAt: model.builtAt,
        active: model.active,
        messages: model.messages,
        note: model.note,
      })),
      stats: twin.learn.stats().map(each => ({
        version: each.version,
        drafts: each.drafts,
        used: each.used,
        edited: each.edited,
        rejected: each.rejected,
        notMe: each.notMe,
        seen: each.seen,
      })),
    };
  };

  return [
    desktop(DESKTOP_TWIN_ROUTES.overview, 'desktop.twin', async () => json(overview())),
    desktop(DESKTOP_TWIN_ROUTES.settings, 'desktop.twinSettings', async ({ body }) => {
      const { addName, ...patch } = parse(twinSettingsRequestSchema, body);
      const before = service.twin.settings.get();
      const myNames =
        addName && !before.myNames.some(name => name.toLowerCase() === addName.toLowerCase())
          ? [...before.myNames, addName].slice(-20)
          : before.myNames;
      await service.setSettings({
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.autoImport !== undefined ? { autoImport: patch.autoImport } : {}),
        ...(patch.cloudDrafts !== undefined ? { cloudDrafts: patch.cloudDrafts } : {}),
        ...(patch.hostPeople !== undefined ? { hostPeople: patch.hostPeople } : {}),
        ...(patch.dialCode !== undefined ? { dialCode: patch.dialCode } : {}),
        myNames,
      });
      return json(overview());
    }),
    desktop(DESKTOP_TWIN_ROUTES.addSource, 'desktop.twinAddSource', async ({ body }) => {
      const { path, kind } = parse(twinAddSourceRequestSchema, body);
      needOn();
      const report = await service.addSource(path, kind);
      const reply: TwinAddSourceReply = report
        ? {
            ok: true,
            needsName: false,
            imported: report.imported.map(each => ({
              label: each.source.label,
              kind: each.source.kind,
              conversations: each.conversations,
              messages: each.messages,
              mine: each.mine,
              people: each.people,
            })),
            failed: report.failed.map(each => ({ name: each.name, message: each.message })),
            questions: report.questions,
          }
        : { ok: true, needsName: true, imported: [], failed: [], questions: 0 };
      return json(reply);
    }),
    desktop(DESKTOP_TWIN_ROUTES.removeSource, 'desktop.twinRemoveSource', async ({ body }) => {
      service.removeSource(parse(twinSourceRequestSchema, body).id);
      return json({ ok: true });
    }),
    desktop(DESKTOP_TWIN_ROUTES.cloudSource, 'desktop.twinCloudSource', async ({ body }) => {
      const { id, allowed } = parse(twinCloudSourceRequestSchema, body);
      service.twin.sources.setCloud(id, allowed);
      return json({ ok: true });
    }),

    desktop(DESKTOP_TWIN_ROUTES.people, 'desktop.twinPeople', async ({ body }) => {
      const { query } = parse(twinPeopleRequestSchema, body);
      service.syncPeople();
      const twin = service.twin;
      const { people, total } = twin.people.list({ query: query.trim() || undefined, limit: TWIN_PEOPLE_SHOWN });
      return json({
        ok: true,
        people: people.map(personView),
        total,
        questions: twin.people.questions(20).map(question => ({
          id: question.id,
          why: question.signals.map(ruleWords),
          a: personView(question.a),
          b: personView(question.b),
        })),
      });
    }),
    desktop(DESKTOP_TWIN_ROUTES.answer, 'desktop.twinAnswer', async ({ body }) => {
      const { id, answer } = parse(twinAnswerRequestSchema, body);
      service.twin.people.answer(id, answer);
      return json({ ok: true });
    }),
    desktop(DESKTOP_TWIN_ROUTES.setPerson, 'desktop.twinSetPerson', async ({ body }) => {
      const { id, group, never } = parse(twinSetPersonRequestSchema, body);
      const twin = service.twin;
      if (group !== undefined) twin.people.setGroup(id, group);
      if (never !== undefined) twin.people.setNever(id, never);
      return json({ ok: true, person: personView(twin.people.get(id)) });
    }),
    desktop(DESKTOP_TWIN_ROUTES.forgetPerson, 'desktop.twinForgetPerson', async ({ body }) => {
      service.twin.forget.person(parse(twinSourceRequestSchema, body).id);
      return json({ ok: true });
    }),

    desktop(DESKTOP_TWIN_ROUTES.voice, 'desktop.twinVoice', async ({ body }) =>
      json(voice(parse(twinVoiceRequestSchema, body).scope)),
    ),
    desktop(DESKTOP_TWIN_ROUTES.addRule, 'desktop.twinAddRule', async ({ body }) => {
      const { scope, text } = parse(twinAddRuleRequestSchema, body);
      service.twin.voice.addRule(scope, text);
      return json(voice(scope));
    }),
    desktop(DESKTOP_TWIN_ROUTES.removeRule, 'desktop.twinRemoveRule', async ({ body }) => {
      service.twin.voice.removeRule(parse(twinRemoveRuleRequestSchema, body).id);
      return json(voice('all'));
    }),
    desktop(DESKTOP_TWIN_ROUTES.rebuild, 'desktop.twinRebuild', async () => {
      needOn();
      service.twin.voice.rebuild({ note: 'asked in the app' });
      return json(voice('all'));
    }),
    desktop(DESKTOP_TWIN_ROUTES.activate, 'desktop.twinActivate', async ({ body }) => {
      service.twin.voice.activate(parse(twinActivateRequestSchema, body).version);
      return json(voice('all'));
    }),

    desktop(DESKTOP_TWIN_ROUTES.waiting, 'desktop.twinWaiting', async () => {
      const reply: TwinWaitingReply = {
        ok: true,
        waiting: service.on()
          ? service.twin.predict.waiting({ limit: TWIN_WAITING_SHOWN }).map(each => ({
              person: each.person,
              kind: each.action.kind,
              platform: each.action.platform,
              to: each.action.to ?? null,
              incoming: each.incoming,
              at: each.at,
              readAt: each.readAt,
              why: each.action.why,
            }))
          : [],
      };
      return json(reply);
    }),
    desktop(DESKTOP_TWIN_ROUTES.draft, 'desktop.twinDraft', async ({ body, signal }) => {
      const { person, incoming, ask } = parse(twinDraftRequestSchema, body);
      needOn();
      if (!incoming.trim() && !ask.trim()) fail('invalid', 'Type what they said, or what you want to say.');
      // In turn with reads and deletes: a draft a model is still writing is not kept after "Delete everything"
      const draft = await service.inTurn(() => {
        needOn();
        return service.twin.predict.reply({ person, incoming, ask, signal });
      });
      const reply: TwinDraftReply = {
        ok: true,
        id: draft.id,
        candidates: draft.candidates,
        examples: draft.examples,
        sensitive: draft.sensitive,
        generator: draft.generator,
        version: draft.version,
        reason: draft.reason ?? null,
      };
      return json(reply);
    }),
    desktop(DESKTOP_TWIN_ROUTES.feedback, 'desktop.twinFeedback', async ({ body }) => {
      const { draftId, kind, final } = parse(twinFeedbackRequestSchema, body);
      const result = service.twin.learn.feedback(draftId, { kind, final });
      return json({ ok: true, learned: result.learned });
    }),

    desktop(DESKTOP_TWIN_ROUTES.quizNext, 'desktop.twinQuizNext', async ({ body }) => {
      const { skip } = parse(twinQuizNextRequestSchema, body);
      needOn();
      const twin = service.twin;
      if (skip !== undefined) twin.quiz.skip(skip);
      const round = await service.inTurn(() => {
        needOn();
        return twin.quiz.next();
      });
      return json({ ok: true, round, stats: quizView(twin.quiz.stats()) });
    }),
    desktop(DESKTOP_TWIN_ROUTES.quizAnswer, 'desktop.twinQuizAnswer', async ({ body }) => {
      const { id, pick } = parse(twinQuizAnswerRequestSchema, body);
      const twin = service.twin;
      const result = twin.quiz.answer(id, pick);
      return json({ ok: true, ...result, stats: quizView(twin.quiz.stats()) });
    }),

    desktop(DESKTOP_TWIN_ROUTES.forgetAll, 'desktop.twinForgetAll', async ({ body }) => {
      parse(twinForgetAllRequestSchema, body);
      await service.forgetEverything();
      return json({ ok: true });
    }),

    // ── The extension ──────────────────────────────────────────────────────────────────────────────────────────
    api(TWIN_API_ROUTES.status, 'twin.status', async () => json({ ok: true, on: service.on() })),
    api(TWIN_API_ROUTES.observe, 'twin.observe', async ({ body }) => {
      const input = parse(twinObserveRequestSchema, body);
      if (!service.on()) return json({ ok: true, on: false, added: 0 });
      const { added } = service.twin.sources.observe({
        platform: input.platform,
        chat: input.chat,
        group: input.group,
        messages: input.messages.map(message => ({
          mine: message.mine,
          text: message.text,
          at: message.at ?? null,
          sender: message.sender,
          gap: message.gap,
        })),
      });
      return json({ ok: true, on: true, added });
    }),
    api(TWIN_API_ROUTES.guidance, 'twin.guidance', async ({ body }) => {
      const input = parse(twinGuidanceRequestSchema, body);
      if (!service.on()) return json({ ok: true, on: false, text: null, version: null, sensitive: null });
      const guidance = service.twin.predict.guidance({
        chat: input.chat,
        platform: input.platform,
        incoming: input.incoming,
        cloud: input.cloud,
      });
      return json({
        ok: true,
        on: true,
        text: guidance?.text ?? null,
        version: guidance?.version ?? null,
        sensitive: guidance?.sensitive ?? null,
      });
    }),
    api(TWIN_API_ROUTES.feedback, 'twin.feedback', async ({ body }) => {
      const input = parse(twinRecordRequestSchema, body);
      if (!service.on()) return json({ ok: true, on: false, learned: false });
      const moment = { chat: input.chat, platform: input.platform, incoming: input.incoming, offered: input.offered };
      if (input.kind === 'offered') {
        // Kept, not learned: the chat will say what he did with it
        service.twin.learn.offered(moment);
        return json({ ok: true, on: true, learned: false });
      }
      const result = service.twin.learn.record(moment, { kind: input.kind, final: input.final });
      return json({ ok: true, on: true, learned: result.learned });
    }),
  ];
}

import {
  brainAddressFor,
  DESKTOP_MODELS_ROUTES,
  desktopModelsCheckReplySchema,
  desktopModelsReplySchema,
} from '@protocol';
import type { DesktopModelsCheckReply, DesktopModelsReply, MirrorModel, MirrorRole, ModelsMirror } from '@protocol';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { callView, Page, Row, Section, Status, Toggle, useView } from '../ui';
import type { ViewProps } from '../registry';
import {
  brainLine,
  freshness,
  hostOf,
  keyWord,
  modelName,
  money,
  outOfStep,
  pendingRole,
  pendingSetting,
  price,
  providerHint,
  ROLE_WORDS,
  summary,
  TABS,
  tokens,
} from './models-text';
import type { ModelsTab } from './models-text';
import { ClaudeCodePlan } from './ClaudeCodePlan';
import './models.css';

const okSchema = z.object({ ok: z.literal(true) });
type Note = { tone: 'ok' | 'error'; text: string } | null;

/**
 * The extension's Models page in the app (docs/desktop-port.md §3, models): its providers, the models that are on,
 * which model does what, local models and usage, read from the picture the browser sends Ava Brain. A change here
 * waits in Ava Brain until the browser makes it. Ava's model on this Mac is the Smart role; its key is typed here and
 * goes only to the Keychain.
 */
export function ModelsView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_MODELS_ROUTES.read, desktopModelsReplySchema, { active, everyMs: 4000 });
  const [tab, setTab] = useState<ModelsTab>('models');
  const [note, setNote] = useState<Note>(null);

  const act = async (path: string, body: unknown, done?: string): Promise<boolean> => {
    setNote(null);
    let ok = false;
    try {
      await callView(path, body, okSchema);
      if (done) setNote({ tone: 'ok', text: done });
      ok = true;
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
    }
    reload();
    return ok;
  };

  return (
    <Page>
      <h1 className="models-title">Models</h1>
      <ClaudeCodePlan active={active} />
      <Status loaded={loaded}>
        {reply => (
          <>
            {freshness(reply, Date.now()) ? (
              <div className="note note-browser">{freshness(reply, Date.now())}</div>
            ) : null}
            {reply.mirror ? <p className="muted models-summary">{summary(reply.mirror)}</p> : null}
            {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
            <div role="tablist" aria-label="Models" className="models-tabs">
              {TABS.map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  id={`models-tab-${item.id}`}
                  aria-selected={tab === item.id}
                  aria-controls={`models-panel-${item.id}`}
                  onClick={() => setTab(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
            <div
              role="tabpanel"
              className="models-panel"
              id={`models-panel-${tab}`}
              aria-labelledby={`models-tab-${tab}`}>
              {tab === 'models' ? <ModelsTabPanel reply={reply} act={act} /> : null}
              {tab === 'roles' && reply.mirror ? <RolesPanel reply={reply} mirror={reply.mirror} act={act} /> : null}
              {tab === 'local' && reply.mirror ? <LocalPanel reply={reply} mirror={reply.mirror} act={act} /> : null}
              {tab === 'usage' && reply.mirror ? <UsagePanel mirror={reply.mirror} /> : null}
            </div>
          </>
        )}
      </Status>
    </Page>
  );
}

type Act = (path: string, body: unknown, done?: string) => Promise<boolean>;

function ModelsTabPanel({ reply, act }: { reply: DesktopModelsReply; act: Act }) {
  const mirror = reply.mirror;
  const [check, setCheck] = useState<DesktopModelsCheckReply | null>(null);
  const [checking, setChecking] = useState(false);
  // The model he is typing a key for, "<providerId>:<model>"
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [key, setKey] = useState('');

  // Each check's number: an answer about a model that has since changed is dropped
  const checkTicket = useRef(0);
  const runCheck = async () => {
    const ticket = ++checkTicket.current;
    setChecking(true);
    let result: DesktopModelsCheckReply;
    try {
      result = await callView(DESKTOP_MODELS_ROUTES.check, {}, desktopModelsCheckReplySchema);
    } catch (error) {
      result = { ok: true, answering: false, models: 0, message: (error as Error).message };
    }
    if (ticket !== checkTicket.current) return;
    setCheck(result);
    setChecking(false);
  };

  // His click: the browser sends this provider's key to Ava Brain on its next round (Chrome must be open)
  const takeBrowserKey = async (model: MirrorModel) => {
    const ok = await act(
      DESKTOP_MODELS_ROUTES.use,
      { providerId: model.providerId, model: model.model, fromBrowser: true },
      'Asked your browser for the key. Ava switches as soon as your browser sends it, in a few seconds while your browser is open.',
    );
    if (ok) setKeyFor(null);
  };
  const waitingKey = reply.pending.some(item => item.change.kind === 'useKey');

  const use = async (model: MirrorModel, typed?: string) => {
    const ok = await act(
      DESKTOP_MODELS_ROUTES.use,
      { providerId: model.providerId, model: model.model, ...(typed ? { key: typed } : {}) },
      `Ava on this Mac uses ${model.label} now. The browser’s Smart role follows.`,
    );
    // A key that was not taken stays in the box, to fix and save again
    if (!ok) return;
    setKey('');
    setKeyFor(null);
  };

  const current = reply.brain.model;
  // Checked once when the view opens and when Ava's model changes: a model that is not there shows at once
  useEffect(() => {
    setCheck(null);
    checkTicket.current += 1;
    setChecking(false);
    if (current) void runCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.baseUrl, current?.model]);
  const stepNote = outOfStep(reply);
  const providerOf = (model: MirrorModel) => mirror?.providers.find(item => item.id === model.providerId);
  const isCurrent = (model: MirrorModel) => {
    const provider = providerOf(model);
    return Boolean(provider && current?.model === model.model && atProvider(current?.baseUrl, provider));
  };
  // Where a key typed for this model goes, shown before he types it
  const keyHost = (model: MirrorModel) => {
    const provider = providerOf(model);
    const address = provider ? brainAddressFor(provider.type, provider.baseUrl) : null;
    return address ? hostOf(address.baseUrl) : 'its provider';
  };
  // A key kept here is used only at the address it was typed for
  const needsKey = (model: MirrorModel) => {
    const provider = providerOf(model);
    return Boolean(provider && !provider.local && !(reply.brain.keySet && atProvider(current?.baseUrl, provider)));
  };

  return (
    <>
      {check && !check.answering ? <div className="note note-error">{check.message}</div> : null}
      {stepNote ? <div className="note note-hold">{stepNote}</div> : null}
      <Section title="Ava on this Mac" hint="The model Ava Brain answers with when the browser is closed.">
        {waitingKey ? (
          <div className="note note-hold">
            Waiting for your browser to send the key. Open your browser if it is closed.
          </div>
        ) : reply.keyNote && Date.now() - reply.keyNote.at < 10 * 60_000 ? (
          <div className={`note note-${reply.keyNote.ok ? 'ok' : 'error'}`}>{reply.keyNote.text}</div>
        ) : null}
        <Row label={brainLine(reply.brain)} hint={check?.message}>
          <button type="button" className="ghost" disabled={!current || checking} onClick={() => void runCheck()}>
            {checking ? 'Checking…' : 'Check'}
          </button>
        </Row>
      </Section>
      {mirror ? (
        <>
          <Section title="Providers" hint="Added and changed in the browser’s Models page, where their keys are kept.">
            {mirror.providers.map(provider => (
              <Row key={provider.id} label={provider.name} hint={providerHint(provider)}>
                <span className={`chip ${provider.hasKey || provider.keyOptional ? 'chip-ok' : 'chip-muted'}`}>
                  <span className="dot" aria-hidden />
                  {keyWord(provider)}
                </span>
              </Row>
            ))}
          </Section>
          <Section title="Available models" hint="The models that are on. One can be Ava’s model on this Mac.">
            {mirror.models.length === 0 ? (
              <p className="empty-line">Add a provider key in the browser, or start Ollama, to see models.</p>
            ) : (
              mirror.models.map(model => {
                const id = `${model.providerId}:${model.model}`;
                return (
                  <div key={id}>
                    <Row
                      label={model.label}
                      hint={[
                        modelName(mirror, model).split(' · ')[0],
                        model.local ? 'Local' : null,
                        price(model.inputUsdPerM, model.outputUsdPerM),
                      ]
                        .filter(Boolean)
                        .join(' · ')}>
                      {isCurrent(model) ? (
                        <span className="chip chip-ok">
                          <span className="dot" aria-hidden />
                          Ava’s model here
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => (needsKey(model) ? setKeyFor(keyFor === id ? null : id) : void use(model))}>
                          Use for Ava here
                        </button>
                      )}
                    </Row>
                    {keyFor === id ? (
                      <form
                        className="models-key settings-form"
                        onSubmit={event => {
                          event.preventDefault();
                          if (key.trim()) void use(model, key.trim());
                        }}>
                        <label>
                          {`${modelName(mirror, model).split(' · ')[0]} API key, for Ava on this Mac: sent only to ${keyHost(model)}`}
                          <input
                            type="password"
                            value={key}
                            autoComplete="off"
                            onChange={event => setKey(event.target.value)}
                            placeholder="Kept in this Mac’s Keychain, never shown again"
                          />
                        </label>
                        <div className="actions">
                          <button type="submit" className="primary" disabled={!key.trim()}>
                            Save
                          </button>
                          {providerOf(model)?.hasKey ? (
                            <button type="button" className="ghost" onClick={() => void takeBrowserKey(model)}>
                              Use the key from your browser
                            </button>
                          ) : null}
                          <button type="button" className="ghost" onClick={() => setKeyFor(null)}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </div>
                );
              })
            )}
          </Section>
        </>
      ) : null}
    </>
  );
}

/** Whether Ava's model here is at this provider's address (the same origin as Ava Brain would reach it at). */
function atProvider(baseUrl: string | undefined, provider: { type: string; baseUrl: string | null }): boolean {
  const address = brainAddressFor(provider.type, provider.baseUrl);
  if (!baseUrl || !address) return false;
  try {
    return new URL(address.baseUrl).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

function RolesPanel({ reply, mirror, act }: { reply: DesktopModelsReply; mirror: ModelsMirror; act: Act }) {
  return (
    <Section
      title="Which model does what"
      hint="Features ask for a kind of model, never a name. Each role picks only from models that are on; Automatic picks the best one.">
      {mirror.roles.map(role => {
        const words = ROLE_WORDS[role.role];
        const waiting = pendingRole(reply, role.role);
        const value = waiting
          ? waiting.change.kind === 'role' && waiting.change.target
            ? `${waiting.change.target.providerId}:${waiting.change.target.model}`
            : ''
          : role.own
            ? `${role.own.providerId}:${role.own.model}`
            : '';
        const auto = role.own || !role.using ? null : modelName(mirror, role.using);
        const hint = [
          words.hint,
          role.standIn ? 'Its provider is down; another model stands in.' : null,
          waiting ? 'Saving in the browser…' : null,
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <Row key={role.role} label={words.label} hint={hint}>
            <select
              aria-label={`${words.label} model`}
              value={value}
              onChange={event => {
                const [providerId, ...rest] = event.target.value.split(':');
                void act(DESKTOP_MODELS_ROUTES.role, {
                  role: role.role satisfies MirrorRole,
                  target: event.target.value ? { providerId, model: rest.join(':') } : null,
                });
              }}>
              <option value="">{auto ? `Automatic (${auto})` : 'Automatic (none available yet)'}</option>
              {value && !role.options.includes(value) ? (
                <option value={value}>{`${modelName(mirror, value)} (not on now)`}</option>
              ) : null}
              {role.options.map(option => (
                <option key={option} value={option}>
                  {modelName(mirror, option)}
                </option>
              ))}
            </select>
          </Row>
        );
      })}
    </Section>
  );
}

function LocalPanel({ reply, mirror, act }: { reply: DesktopModelsReply; mirror: ModelsMirror; act: Act }) {
  const prefer = pendingSetting(reply, 'preferLocalLight') ?? mirror.light.preferLocalLight;
  const fallback = pendingSetting(reply, 'fallbackLocal') ?? mirror.light.fallbackLocal;
  const local = mirror.models.filter(model => model.local);
  return (
    <>
      <Section title="Light work">
        <Row
          label="Prefer local for light tasks"
          hint="Summaries, titles, sorting, routine steps, Inbox summaries and reflection run on a local model when one is running.">
          <Toggle
            label="Prefer local for light tasks"
            checked={prefer}
            onChange={value => void act(DESKTOP_MODELS_ROUTES.setting, { key: 'preferLocalLight', value })}
          />
        </Row>
      </Section>
      <Section title="When the cloud fails">
        <Row
          label="Finish on a local model"
          hint="When a cloud model’s key, quota, rate limit or service fails, the same step runs again on a model on this computer.">
          <Toggle
            label="Finish on a local model"
            checked={fallback}
            onChange={value => void act(DESKTOP_MODELS_ROUTES.setting, { key: 'fallbackLocal', value })}
          />
        </Row>
      </Section>
      <Section title="Local models" hint="Free and private: they run on this computer.">
        {local.length === 0 ? (
          <p className="empty-line">No local models. Start Ollama or LM Studio, then turn a model on in the browser.</p>
        ) : (
          local.map(model => (
            <Row
              key={`${model.providerId}:${model.model}`}
              label={model.label}
              hint={modelName(mirror, model).split(' · ')[0]}
            />
          ))
        )}
      </Section>
    </>
  );
}

function UsagePanel({ mirror }: { mirror: ModelsMirror }) {
  const { spend, usage } = mirror;
  const most = Math.max(...usage.days.map(day => day.costUsd), 0);
  const total = usage.days.reduce((sum, day) => sum + day.costUsd, 0);
  return (
    <>
      <Section title="Spending today">
        <Row
          label={money(spend.today.costUsd)}
          hint={`${tokens(spend.today.tokens)} tokens · ${spend.today.calls} calls`}
        />
        <Row label="Cost cap" hint="Every model with a known price counts, from any provider. Local models are free.">
          <span>{spend.dailyCostCapUsd ? `${money(spend.dailyCostCapUsd)} a day` : 'No cap'}</span>
        </Row>
        <Row
          label="Tokens with no price"
          hint="Models whose price is unknown stop at this many tokens a day. 0 means no cap.">
          <span>{spend.unpricedDailyTokenCap ? tokens(spend.unpricedDailyTokenCap) : 'No cap'}</span>
        </Row>
      </Section>
      <Section title="Usage" hint={`Last 30 days: ${money(total)}. Caps are changed in the browser.`}>
        {usage.days.every(day => day.calls === 0) ? (
          <p className="empty-line">No model calls in this period.</p>
        ) : (
          <>
            <div className="models-bars" role="img" aria-label={`Cost by day, last 30 days: ${money(total)}`}>
              {usage.days.map(day => (
                <span
                  key={day.key}
                  title={`${day.key}: ${money(day.costUsd)}, ${tokens(day.tokens)} tokens`}
                  style={{ height: `${most ? Math.max(4, (day.costUsd / most) * 100) : 4}%` }}
                />
              ))}
            </div>
            {usage.models.map(model => (
              <Row
                key={model.key}
                label={modelName(mirror, model.key)}
                hint={`${tokens(model.tokens)} tokens · ${model.calls} calls`}>
                <span>{money(model.costUsd)}</span>
              </Row>
            ))}
          </>
        )}
      </Section>
    </>
  );
}

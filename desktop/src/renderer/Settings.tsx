import { DESKTOP_MODELS_ROUTES, desktopModelsCheckReplySchema, desktopModelsReplySchema } from '@protocol';
import type { ModelStatusReply } from '@protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MODEL_PRESETS, modelChoices, modelFromForm, originOf, presetFor, retiringNote } from './model-presets';
import { callView, useView } from './views/ui';

// The dropdown's last choice: a model name typed by hand
const OTHER = '__other__';

// Where each provider hands out its key, so he knows what to paste
const KEY_FROM: Record<string, string> = {
  gemini: 'Google AI Studio › Get API key (aistudio.google.com)',
  anthropic: 'Claude Console › API keys (platform.claude.com)',
  openai: 'OpenAI Platform › API keys (platform.openai.com)',
  openrouter: 'OpenRouter › Keys (openrouter.ai)',
};

/**
 * Ava's model on this Mac (docs/desktop-app.md §7, D7a). With one set, Ava Brain answers the chat itself and the
 * browser is only needed for pages. The key goes to the Keychain through Ava Brain; the window never reads it back.
 */
export function Settings({ status, onChanged }: { status: ModelStatusReply | null; onChanged: () => void }) {
  const current = status?.model ?? null;
  const [provider, setProvider] = useState(current?.provider ?? MODEL_PRESETS[0].provider);
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? MODEL_PRESETS[0].baseUrl);
  const [model, setModel] = useState(current?.model ?? MODEL_PRESETS[0].models[0].id);
  // He chose "Another model" and types its name
  const [typing, setTyping] = useState(false);
  // What the provider itself lists for the kept key, at the address it was asked
  const [listed, setListed] = useState<{ origin: string; ids: string[]; note: string } | null>(null);
  const [listing, setListing] = useState(false);
  // The models the browser's own Models page has on, by provider type
  const browser = useView(DESKTOP_MODELS_ROUTES.read, desktopModelsReplySchema, { everyMs: 0 });

  // Each read's number: a slow answer for an older address is dropped
  const ticket = useRef(0);
  const readList = useCallback(async () => {
    const mine = (ticket.current += 1);
    setListing(true);
    try {
      const reply = await callView(DESKTOP_MODELS_ROUTES.check, {}, desktopModelsCheckReplySchema);
      if (mine !== ticket.current) return;
      setListed({
        origin: originOf(current?.baseUrl ?? ''),
        ids: reply.ids ?? [],
        note: reply.answering ? `${reply.models} models from the provider.` : reply.message,
      });
    } catch (error) {
      if (mine !== ticket.current) return;
      setListed({ origin: originOf(current?.baseUrl ?? ''), ids: [], note: (error as Error).message });
    }
    setListing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.baseUrl]);
  // Once a model is kept with its key, the provider's own list fills the dropdown
  const canList = Boolean(current) && (status?.keySet || !presetFor(current?.provider ?? '').needsKey);
  useEffect(() => {
    if (canList) void readList();
  }, [canList, readList]);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  // The form starts from what Ava Brain has, once it says
  const loaded = current ? `${current.provider}|${current.baseUrl}|${current.model}` : '';
  useEffect(() => {
    if (!current) return;
    setProvider(current.provider);
    setBaseUrl(current.baseUrl);
    setModel(current.model);
    setTyping(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  if (!status) {
    return (
      <main className="keys">
        <div className="note note-hold">Ava Brain is not answering, so Ava’s model cannot be set now.</div>
      </main>
    );
  }

  const preset = presetFor(provider);
  // A kept key is used only at the address it was typed for: a new address needs its key again (Ava Brain forgets it)
  const sameProvider = Boolean(current) && originOf(current!.baseUrl) === originOf(baseUrl);
  const keyNeeded = preset.needsKey && !(sameProvider && status.keySet);

  const choose = (next: string) => {
    const chosen = presetFor(next);
    setProvider(chosen.provider);
    setBaseUrl(chosen.baseUrl);
    setModel(chosen.models[0]?.id ?? '');
    setTyping(chosen.models.length === 0);
    setKey('');
  };

  // The dropdown: the provider's top models, what it lists for the kept key, and what the browser has on for it
  const mirror = browser.loaded.state === 'ok' ? browser.loaded.data.mirror : null;
  const browserIds = (mirror?.models ?? [])
    .filter(item => mirror?.providers.find(provider => provider.id === item.providerId)?.type === provider)
    .map(item => item.model);
  const listedIds = listed && listed.origin === originOf(baseUrl) ? listed.ids : [];
  const choices = modelChoices(preset, listedIds, browserIds);
  const known = choices.some(item => item.id === model);
  // The model kept now stays in the dropdown, so he can go back to it
  const kept =
    current && originOf(current.baseUrl) === originOf(baseUrl) && !choices.some(item => item.id === current.model)
      ? current.model
      : null;
  const retiring = retiringNote(model);

  const save = async () => {
    const chosen = modelFromForm({ provider, baseUrl, model });
    if (typeof chosen === 'string') return setNote({ tone: 'error', text: chosen });
    if (keyNeeded && !key.trim()) return setNote({ tone: 'error', text: `${preset.label} needs its API key.` });
    setBusy(true);
    setNote(null);
    const result = await window.ava.setModel(chosen, key.trim() || undefined);
    setBusy(false);
    setKey('');
    if (!result.ok) return setNote({ tone: 'error', text: result.message ?? 'Ava Brain did not take it.' });
    setNote({ tone: 'ok', text: 'Saved. Ava answers here now, with the browser open or closed.' });
    onChanged();
    // A new key can reach other models: ask the provider again
    if (status?.keySet || key.trim()) void readList();
  };

  const forget = async () => {
    setBusy(true);
    const result = await window.ava.setModel(null);
    setBusy(false);
    setNote(
      result.ok ? { tone: 'ok', text: 'Forgotten, key and all.' } : { tone: 'error', text: result.message ?? '' },
    );
    onChanged();
  };

  return (
    <main className="keys">
      <section aria-labelledby="model-title">
        <h2 id="model-title">Ava’s model</h2>
        <p className="muted">
          {status.ready
            ? `Ava answers on this Mac with ${current?.model}. The browser is used only when a task needs a page.`
            : 'Set the model Ava thinks with. Until then, chat waits for the browser.'}
        </p>
        {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
        <form
          className="card settings-form"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}>
          <label>
            Provider
            <select value={provider} onChange={event => choose(event.target.value)}>
              {MODEL_PRESETS.map(item => (
                <option key={item.provider} value={item.provider}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Address
            <input
              value={baseUrl}
              onChange={event => setBaseUrl(event.target.value)}
              placeholder="https://…/v1"
              spellCheck={false}
            />
          </label>
          <label>
            Model
            <select
              value={typing ? OTHER : model}
              onChange={event => {
                const next = event.target.value;
                setTyping(next === OTHER);
                if (next !== OTHER) setModel(next);
              }}>
              {!typing && model && !known && model !== kept ? <option value={model}>{model}</option> : null}
              {kept ? <option value={kept}>{`${kept} (kept now)`}</option> : null}
              {choices.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
              <option value={OTHER}>Another model…</option>
            </select>
          </label>
          {typing ? (
            <label>
              Model name
              <input
                value={model}
                onChange={event => setModel(event.target.value)}
                placeholder="As the provider writes it"
                spellCheck={false}
              />
            </label>
          ) : null}
          {retiring ? (
            <div className="note note-hold">{`${retiring} Choose another so Ava keeps answering.`}</div>
          ) : null}
          {canList && originOf(current!.baseUrl) === originOf(baseUrl) ? (
            <p className="muted">
              {listing ? 'Asking the provider which models this key can use…' : (listed?.note ?? '')}{' '}
              <button type="button" className="ghost" disabled={listing} onClick={() => void readList()}>
                Refresh the list
              </button>
            </p>
          ) : null}
          {preset.needsKey ? (
            <label>
              API key
              <input
                type="password"
                value={key}
                autoComplete="off"
                onChange={event => setKey(event.target.value)}
                placeholder={
                  sameProvider && status.keySet
                    ? 'Kept in the Keychain. Paste a new one to change it.'
                    : 'Paste it here'
                }
              />
              {KEY_FROM[provider] ? <span className="muted">{`From ${KEY_FROM[provider]}.`}</span> : null}
            </label>
          ) : (
            <p className="muted">Runs on this Mac: no key, and nothing leaves it.</p>
          )}
          <div className="actions">
            <button type="submit" className="primary" disabled={busy}>
              Save
            </button>
            {current ? (
              <button type="button" className="ghost" disabled={busy} onClick={() => void forget()}>
                Forget
              </button>
            ) : null}
          </div>
        </form>
      </section>

      <section aria-labelledby="capabilities-title">
        <h2 id="capabilities-title">What Ava can use</h2>
        <ul className="rows">
          {status.capabilities.map(item => (
            <li key={item.id}>
              <span>
                <strong>{item.label.charAt(0).toUpperCase() + item.label.slice(1)}</strong>
                <span className="muted"> · {item.connected ? item.detail : `not connected: ${item.detail}`}</span>
              </span>
              <span className={`chip ${item.connected ? 'chip-ok' : 'chip-muted'}`}>
                <span className="dot" aria-hidden />
                {item.connected ? 'Connected' : 'Not connected'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

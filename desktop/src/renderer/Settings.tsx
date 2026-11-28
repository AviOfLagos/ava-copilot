import type { ModelStatusReply } from '@protocol';
import { useEffect, useState } from 'react';
import { MODEL_PRESETS, modelFromForm, originOf, presetFor } from './model-presets';

/**
 * Ava's model on this Mac (docs/desktop-app.md §7, D7a). With one set, Ava Brain answers the chat itself and the
 * browser is only needed for pages. The key goes to the Keychain through Ava Brain; the window never reads it back.
 */
export function Settings({ status, onChanged }: { status: ModelStatusReply | null; onChanged: () => void }) {
  const current = status?.model ?? null;
  const [provider, setProvider] = useState(current?.provider ?? MODEL_PRESETS[0].provider);
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? MODEL_PRESETS[0].baseUrl);
  const [model, setModel] = useState(current?.model ?? MODEL_PRESETS[0].model);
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
    setModel(chosen.model);
    setKey('');
  };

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
            <input value={model} onChange={event => setModel(event.target.value)} spellCheck={false} />
          </label>
          {preset.needsKey ? (
            <label>
              API key
              <input
                type="password"
                value={key}
                autoComplete="off"
                onChange={event => setKey(event.target.value)}
                placeholder={sameProvider && status.keySet ? 'Kept in the Keychain. Type a new one to change it.' : ''}
              />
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

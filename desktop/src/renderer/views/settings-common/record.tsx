import { DESKTOP_SETTINGS_ROUTES, desktopSettingsListReplySchema, desktopSettingsSetReplySchema } from '@protocol';
import type { SettingsRecord, SettingsRecordName } from '@protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { z } from 'zod';
import { Status, callView } from '../ui';
import type { Loaded } from '../ui';
import { SharedPoller } from './poller';
import './settings.css';

/**
 * The Settings sections shared with the extension (docs/desktop-port.md §1): each reads its record from Ava Brain's
 * mirror and changes it there; the extension takes the change on its next tick. A change from the extension shows
 * here within a few seconds.
 */

export type Value = Record<string, unknown>;

// While Settings is shown: the extension's changes show this soon. One read serves every section (./poller.ts)
const READ_MS = 5000;
const READ_MAX_MS = 60_000;
const list = new SharedPoller(
  () => callView(DESKTOP_SETTINGS_ROUTES.list, {}, desktopSettingsListReplySchema),
  READ_MS,
  READ_MAX_MS,
);

function useSettingsList(): { loaded: Loaded<z.infer<typeof desktopSettingsListReplySchema>>; reload: () => void } {
  const [loaded, setLoaded] = useState<Loaded<z.infer<typeof desktopSettingsListReplySchema>>>({ state: 'loading' });
  useEffect(() => list.subscribe(setLoaded), []);
  const reload = useCallback(() => list.refresh(), []);
  return { loaded, reload };
}

export const NOT_SENT_YET =
  'These settings come from Ava Copilot in Chrome. Open Chrome with Ava Copilot paired to Ava Brain, and they show here.';

/** Reads every shared record and changes them one at a time. */
export function useSettingsRecord(name: SettingsRecordName): {
  loaded: Loaded<Value | null>;
  save: (changes: Value) => Promise<void>;
  note: string | null;
  reload: () => void;
} {
  const { loaded, reload } = useSettingsList();
  // His change shows at once, and stays until Ava Brain's next answer holds it
  const [saved, setSaved] = useState<SettingsRecord | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const newest = useMemo((): SettingsRecord | null => {
    if (loaded.state !== 'ok') return null;
    const found = loaded.data.records.find(item => item.name === name) ?? null;
    return saved && (!found || saved.updatedAt > found.updatedAt) ? saved : found;
  }, [loaded, saved, name]);
  const record = useMemo(
    (): Loaded<Value | null> => (loaded.state === 'ok' ? { state: 'ok', data: newest?.value ?? null } : loaded),
    [loaded, newest],
  );
  const save = useCallback(
    async (changes: Value) => {
      setNote(null);
      try {
        // Made on the copy shown: Ava Brain refuses it if the record changed since, so nothing newer is undone
        const reply = await callView(
          DESKTOP_SETTINGS_ROUTES.set,
          { name, changes, base: newest?.updatedAt ?? 0 },
          desktopSettingsSetReplySchema,
        );
        setSaved(reply.record);
      } catch (error) {
        setNote((error as Error).message);
      }
      reload();
    },
    [name, newest, reload],
  );
  return { loaded: record, save, note, reload };
}

/** A record's section: loading, a failure, "not sent yet", or the controls. */
export function RecordStatus({
  loaded,
  note,
  children,
}: {
  loaded: Loaded<Value | null>;
  note: string | null;
  children: (value: Value) => ReactNode;
}) {
  return (
    <>
      {note ? <div className="note note-error">{note}</div> : null}
      <Status loaded={loaded} empty={value => (value ? null : NOT_SENT_YET)}>
        {value => children(value!)}
      </Status>
    </>
  );
}

export const text = (value: Value, key: string, fallback = ''): string =>
  typeof value[key] === 'string' ? (value[key] as string) : fallback;
export const num = (value: Value, key: string, fallback = 0): number =>
  typeof value[key] === 'number' && Number.isFinite(value[key]) ? (value[key] as number) : fallback;
export const bool = (value: Value, key: string): boolean => value[key] === true;

/** A text field saved when it is left, as in the extension. */
export function TextField({
  label,
  value,
  onSave,
  multiline = false,
  check,
  placeholder,
}: {
  label: string;
  value: string;
  onSave: (value: string) => void;
  multiline?: boolean;
  // A sentence saying what is wrong, or null
  check?: (value: string) => string | null;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const problem = draft !== null && check ? check(draft) : null;
  const leave = () => {
    if (draft !== null && draft !== value && !problem) onSave(draft);
    if (!problem) setDraft(null);
  };
  const props = {
    'aria-label': label,
    value: shown,
    placeholder,
    'aria-invalid': problem ? true : undefined,
    onBlur: leave,
  };
  return (
    <span className="settings-field">
      {multiline ? (
        <textarea rows={3} {...props} onChange={event => setDraft(event.target.value)} />
      ) : (
        <input type="text" {...props} onChange={event => setDraft(event.target.value)} />
      )}
      {problem ? <span className="settings-problem">{problem}</span> : null}
    </span>
  );
}

/** A number saved when it is left; a value outside min…max is not saved. */
export function NumberField({
  label,
  value,
  min,
  max,
  step,
  onSave,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  step?: number;
  onSave: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const leave = () => {
    const parsed = Number(draft);
    if (
      draft !== null &&
      draft.trim() &&
      Number.isFinite(parsed) &&
      parsed >= min &&
      (max === undefined || parsed <= max)
    ) {
      if (parsed !== value) onSave(parsed);
    }
    setDraft(null);
  };
  return (
    <input
      className="settings-number"
      type="number"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={draft ?? value}
      onChange={event => setDraft(event.target.value)}
      onBlur={leave}
    />
  );
}

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value as T)}>
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

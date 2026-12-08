import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { ZodType } from 'zod';
import { Icon } from '../icons';

/**
 * What every feature view shares (docs/desktop-port.md): reading its Ava Brain route, and the plain parts settings
 * pages are made of. Styles are in styles.css under "Feature views".
 */

export type Loaded<T> = { state: 'loading' } | { state: 'ok'; data: T } | { state: 'error'; message: string };

/** Calls a view's own Ava Brain route and checks the reply's shape. */
export async function callView<T>(path: string, body: unknown, schema: ZodType<T>): Promise<T> {
  const reply = await window.ava.view(path, body);
  if (!reply.ok) throw new Error(reply.message);
  const parsed = schema.safeParse(reply.data);
  if (!parsed.success) throw new Error('Ava Brain answered in a shape this window does not know. Update Ava Brain.');
  return parsed.data;
}

/**
 * Reads a route while the view is shown, again every `everyMs` (0: once), and on `reload()`. A failed read keeps
 * the last good data on screen and says why.
 */
export function useView<T>(
  path: string,
  schema: ZodType<T>,
  options: { body?: unknown; everyMs?: number; active?: boolean } = {},
): { loaded: Loaded<T>; reload: () => void } {
  const { everyMs = 0, active = true } = options;
  const body = JSON.stringify(options.body ?? {});
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  // Each read's number: a reply to an older read, or to another path or body, is dropped
  const latest = useRef(0);
  const read = useCallback(() => {
    const ticket = ++latest.current;
    callView(path, JSON.parse(body), schemaRef.current)
      .then(data => {
        if (ticket === latest.current) setLoaded({ state: 'ok', data });
      })
      .catch((error: Error) => {
        if (ticket !== latest.current) return;
        setLoaded(current => (current.state === 'ok' ? current : { state: 'error', message: error.message }));
      });
  }, [path, body]);
  // Another path or body is another question: the last answer is not its answer
  useEffect(() => {
    setLoaded({ state: 'loading' });
    return () => {
      latest.current += 1;
    };
  }, [path, body]);
  useEffect(() => {
    if (!active) return;
    read();
    if (!everyMs) return;
    const timer = setInterval(read, everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs, read]);
  return { loaded, reload: read };
}

/** A view's scrolling page, the same column as Keys and Settings. */
export function Page({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <main className={wide ? 'page page-wide' : 'page'}>{children}</main>;
}

export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {hint ? <p className="section-hint">{hint}</p> : null}
      <div className="section-body">{children}</div>
    </section>
  );
}

/** A labelled row: the words on the left, the control on the right. */
export function Row({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="row-line">
      <div className="row-words">
        <span className="row-label">{label}</span>
        {hint ? <span className="row-hint">{hint}</span> : null}
      </div>
      {children ? <div className="row-control">{children}</div> : null}
    </div>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="toggle"
      disabled={disabled}
      onClick={() => onChange(!checked)}>
      <span className="toggle-knob" aria-hidden />
    </button>
  );
}

/** Loading, a failure in plain words, or nothing yet: the same three states on every view. */
export function Status<T>({
  loaded,
  empty,
  children,
}: {
  loaded: Loaded<T>;
  empty?: (data: T) => ReactNode | null;
  children: (data: T) => ReactNode;
}) {
  if (loaded.state === 'loading')
    return (
      <p className="muted loading-line" role="status">
        Loading…
      </p>
    );
  if (loaded.state === 'error')
    return (
      <div className="note note-error status-error" role="alert">
        <strong>This page could not load.</strong>
        <span>{loaded.message}</span>
        <span className="status-next">
          Open another page and come back to try again. If it keeps happening, Help shows what is not working.
        </span>
      </div>
    );
  const nothing = empty?.(loaded.data);
  if (nothing) return <div className="empty-line">{nothing}</div>;
  return <>{children(loaded.data)}</>;
}

/**
 * A page or list with nothing in it yet: what will be here, in one plain line, and the next step when there is one.
 * Never a bare "No data".
 */
export function Empty({
  icon,
  title,
  children,
  action,
  compact,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  // One line high, for an empty part of a page that has more below it
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'empty-state empty-state-compact' : 'empty-state'}>
      {icon ? (
        <span className="empty-icon" aria-hidden="true">
          <Icon icon={icon} size={20} />
        </span>
      ) : null}
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

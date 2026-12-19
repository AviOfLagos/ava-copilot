import { useCallback, useEffect, useState } from 'react';
import {
  CALENDAR_ACCESS,
  DESKTOP_CALENDAR_ROUTES,
  DESKTOP_PERMISSIONS_ROUTES,
  permissionsLogReplySchema,
  permissionsPairAgainReplySchema,
  permissionsReadReplySchema,
} from '@protocol';
import type { CalendarAccess, PermissionLogEntry, PermissionTool, PermissionsView } from '@protocol';
import type { MacPermission, MacPermissionState, MacPermissions } from '../../../shared/ipc';
import { requestId } from '../../chat/useChats';
import './permissions.css';
import { Row, Section, Status, callView, useView } from '../ui';
import {
  KIND_TITLES,
  MAC_ROWS,
  MAC_STATES,
  MODES,
  POLICY_LABELS,
  calendarState,
  outcomeLabel,
  outcomeTone,
  placeLabel,
  AUTO_CONFIRM,
  PAIR_AGAIN_HINT,
  pairAgainOpen,
  reasonsLine,
  ruleEnds,
  ruleTarget,
  ruleUse,
  unsetBrowser,
} from './text';

const message = (error: unknown) => (error instanceof Error ? error.message : 'Ava Brain did not answer.');

/**
 * Settings › Permissions (docs/desktop-chat-parity.md, PR 2), as Claude Code's: how Ava asks (a mode), a rule per tool,
 * what she did and who allowed it, and what macOS lets her use. Kept in Ava Brain; WhatsApp and the window share it.
 */
export function PermissionsSettings() {
  const { loaded, reload } = useView(DESKTOP_PERMISSIONS_ROUTES.read, permissionsReadReplySchema);
  const [view, setView] = useState<PermissionsView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmAuto, setConfirmAuto] = useState(false);
  useEffect(() => {
    if (loaded.state === 'ok') setView(loaded.data);
  }, [loaded]);

  const change = async (path: string, body: Record<string, unknown>) => {
    setProblem(null);
    try {
      setView(await callView(path, { requestId: requestId(), ...body }, permissionsReadReplySchema));
      // The banner on every screen reads the mode again at once
      window.dispatchEvent(new Event('ava-permissions-changed'));
    } catch (error) {
      setProblem(message(error));
      reload();
    }
  };

  return (
    <div className="settings-stack">
      {problem ? <div className="note note-error">{problem}</div> : null}
      <Status loaded={view ? { state: 'ok', data: view } : loaded}>
        {data => (
          <>
            <Section
              title="How Ava asks"
              hint="For everything she does from this window, WhatsApp and her jobs. A message to another person always asks you first, with its exact words.">
              <div className="perm-modes" role="radiogroup" aria-label="How Ava asks">
                {MODES.map(mode => (
                  <label
                    key={mode.id}
                    aria-label={mode.label}
                    className={`perm-mode${data.mode === mode.id ? ' perm-mode-on' : ''}`}>
                    <input
                      type="radio"
                      name="perm-mode"
                      value={mode.id}
                      checked={data.mode === mode.id}
                      onChange={() =>
                        mode.id === 'auto'
                          ? setConfirmAuto(true)
                          : void change(DESKTOP_PERMISSIONS_ROUTES.mode, { mode: mode.id })
                      }
                    />
                    <span>
                      <strong>{mode.label}</strong>
                      <small className="muted">{mode.hint}</small>
                    </span>
                  </label>
                ))}
              </div>
              {confirmAuto && data.mode !== 'auto' ? (
                <div className="note note-hold perm-confirm" role="alertdialog" aria-label="Turn on Auto-accept?">
                  <p>{AUTO_CONFIRM}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmAuto(false);
                      void change(DESKTOP_PERMISSIONS_ROUTES.mode, { mode: 'auto', confirmed: true });
                    }}>
                    Turn on Auto-accept
                  </button>{' '}
                  <button type="button" className="ghost" onClick={() => setConfirmAuto(false)}>
                    Cancel
                  </button>
                </div>
              ) : null}
            </Section>
            <Tools
              tools={data.tools}
              onPolicy={(tool, policy) => void change(DESKTOP_PERMISSIONS_ROUTES.tool, { tool, policy })}
            />
            {data.rules.length ? (
              <Section
                title="What you always allow"
                hint="From “Always allow” on a card. Each ends on its own; the tool still asks for anything else.">
                <ul className="perm-rules">
                  {data.rules.map(rule => (
                    <li key={`${rule.tool}|${rule.scope}`}>
                      <span>
                        <strong>{ruleTarget(rule)}</strong>
                        <small className="muted">
                          {rule.label} · {ruleUse(rule)} · {ruleEnds(rule)}
                        </small>
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        aria-label={`Stop allowing ${rule.label}: ${ruleTarget(rule)}`}
                        onClick={() =>
                          void change(DESKTOP_PERMISSIONS_ROUTES.ruleRemove, { tool: rule.tool, scope: rule.scope })
                        }>
                        Stop allowing
                      </button>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
            <p className="muted perm-reset">
              {confirmReset ? (
                <>
                  Every rule goes back to how Ava came, and the mode to Ask first.{' '}
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setConfirmReset(false);
                      void change(DESKTOP_PERMISSIONS_ROUTES.reset, {});
                    }}>
                    Reset
                  </button>{' '}
                  <button type="button" className="ghost" onClick={() => setConfirmReset(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirmReset(true)}>
                  Back to how Ava came
                </button>
              )}
            </p>
          </>
        )}
      </Status>
      <PairAgain />
      <ActivityLog />
      <ThisMac />
    </div>
  );
}

/**
 * A browser already paired is never replaced without a code (any program on this Mac can claim to be Ava Copilot).
 * His click here lets one browser pair on its own for a few minutes.
 */
function PairAgain() {
  const [until, setUntil] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Section title="Your browser" hint={PAIR_AGAIN_HINT}>
      {problem ? <div className="note note-error">{problem}</div> : null}
      {until && until > Date.now() ? (
        <p className="muted">{pairAgainOpen(until)}</p>
      ) : (
        <button
          type="button"
          onClick={() => {
            setProblem(null);
            void callView(
              DESKTOP_PERMISSIONS_ROUTES.pairAgain,
              { requestId: requestId() },
              permissionsPairAgainReplySchema,
            )
              .then(reply => setUntil(reply.until))
              .catch(error => setProblem(message(error)));
          }}>
          Pair a browser again
        </button>
      )}
    </Section>
  );
}

function Tools({
  tools,
  onPolicy,
}: {
  tools: PermissionTool[];
  onPolicy: (tool: string, policy: PermissionTool['policy'] | null) => void;
}) {
  const kinds = (['read', 'change', 'send', 'act'] as const).filter(kind => tools.some(tool => tool.kind === kind));
  return (
    <Section
      title="Each tool"
      hint="Ask first shows a card in the chat (Allow once, Always allow, Deny) or a code on WhatsApp. A connected service’s own tools have their rules in Connections.">
      {kinds.map(kind => (
        <div key={kind} className="perm-group">
          <h4 className="perm-kind">{KIND_TITLES[kind]}</h4>
          {tools
            .filter(tool => tool.kind === kind)
            .map(tool => (
              <Row
                key={tool.name}
                label={tool.label}
                hint={
                  <>
                    {tool.description}
                    {tool.set && tool.at ? (
                      <>
                        {' '}
                        <span className="perm-set">
                          Set {new Date(tool.at).toLocaleDateString()}.{' '}
                          <button type="button" className="ghost" onClick={() => onPolicy(tool.name, null)}>
                            Undo
                          </button>
                        </span>
                      </>
                    ) : null}
                  </>
                }>
                <select
                  aria-label={`${tool.label}: rule`}
                  value={unsetBrowser(tool) ? 'default' : tool.policy}
                  onChange={event => onPolicy(tool.name, event.target.value as PermissionTool['policy'])}>
                  {/* Nothing set for the browser: his chats use it, jobs do not; his "Always" lets jobs too */}
                  {unsetBrowser(tool) ? (
                    <option value="default" disabled>
                      Your chats only
                    </option>
                  ) : null}
                  {(tool.locked ? (['ask', 'off'] as const) : (['ask', 'always', 'off'] as const)).map(policy => (
                    <option key={policy} value={policy}>
                      {POLICY_LABELS[policy]}
                    </option>
                  ))}
                </select>
              </Row>
            ))}
        </div>
      ))}
    </Section>
  );
}

function ActivityLog() {
  const { loaded, reload } = useView(DESKTOP_PERMISSIONS_ROUTES.log, permissionsLogReplySchema, {
    body: { limit: 100 },
    everyMs: 15_000,
  });
  const [cleared, setCleared] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const clear = async () => {
    setConfirm(false);
    await callView(DESKTOP_PERMISSIONS_ROUTES.clearLog, { requestId: requestId() }, permissionsLogReplySchema).catch(
      () => undefined,
    );
    setCleared(true);
    reload();
  };
  return (
    <Section
      title="What Ava did"
      hint="Each tool she used, from where, and who allowed it. It keeps which inputs a tool had, never what they said or a number.">
      <Status loaded={loaded} empty={data => (data.entries.length ? null : cleared ? 'Cleared.' : 'Nothing yet.')}>
        {data => (
          <>
            {reasonsLine(data.reasons) ? (
              <p className="muted perm-reasons">Why, lately: {reasonsLine(data.reasons)}</p>
            ) : null}
            <ul className="perm-log">
              {data.entries.map((entry: PermissionLogEntry) => (
                <li key={entry.id}>
                  <time className="muted">{new Date(entry.at).toLocaleString()}</time>
                  <span className="perm-log-tool">{entry.tool.replace(/_/g, ' ')}</span>
                  <span className="perm-log-summary">{entry.summary}</span>
                  <span className="muted">{placeLabel(entry.conversation)}</span>
                  <span className={`perm-outcome perm-outcome-${outcomeTone(entry)}`}>{outcomeLabel(entry)}</span>
                </li>
              ))}
            </ul>
            <p className="muted">
              {confirm ? (
                <>
                  The list is emptied; nothing Ava did is undone.{' '}
                  <button type="button" className="ghost" onClick={() => void clear()}>
                    Clear
                  </button>{' '}
                  <button type="button" className="ghost" onClick={() => setConfirm(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setConfirm(true)}>
                  Clear this list
                </button>
              )}
            </p>
          </>
        )}
      </Status>
    </Section>
  );
}

async function readCalendar(request: boolean): Promise<CalendarAccess | null> {
  const reply = await window.ava.view(request ? DESKTOP_CALENDAR_ROUTES.request : DESKTOP_CALENDAR_ROUTES.status);
  if (!reply.ok) return null;
  const access = (reply.data as { access?: unknown } | null)?.access;
  return CALENDAR_ACCESS.includes(access as CalendarAccess) ? (access as CalendarAccess) : null;
}

function ThisMac() {
  const [mac, setMac] = useState<MacPermissions | null>(null);
  const [calendar, setCalendar] = useState<MacPermissionState>('unknown');
  const read = useCallback(async () => {
    setMac(await window.ava.macPermissions().catch(() => null));
    const access = await readCalendar(false).catch(() => null);
    setCalendar(access ? calendarState(access) : 'unknown');
  }, []);
  useEffect(() => {
    void read();
    // Back from System Settings: read again
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [read]);
  const fix = async (which: MacPermission) => {
    if (which === 'calendars' && calendar === 'not-determined') {
      const access = await readCalendar(true).catch(() => null);
      setCalendar(access ? calendarState(access) : 'unknown');
      return;
    }
    setMac(await window.ava.macPermissionFix(which).catch(() => mac));
  };
  const stateOf = (id: MacPermission): MacPermissionState => (id === 'calendars' ? calendar : (mac?.[id] ?? 'unknown'));
  return (
    <Section
      title="This Mac"
      hint="What macOS lets Ava use. Only you can allow these, in macOS’s own prompt or System Settings.">
      {MAC_ROWS.map(row => {
        const state = stateOf(row.id);
        const used = row.id === 'microphone' || row.id === 'calendars';
        return (
          <Row key={row.id} label={row.label} hint={row.hint}>
            <span className={`perm-mac perm-mac-${state === 'granted' ? 'ok' : used ? 'warn' : 'muted'}`}>
              {MAC_STATES[state]}
            </span>
            {used && state !== 'granted' ? (
              <button type="button" onClick={() => void fix(row.id)}>
                {state === 'not-determined' ? 'Allow' : 'Open System Settings'}
              </button>
            ) : null}
          </Row>
        );
      })}
    </Section>
  );
}

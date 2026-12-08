import type { DesktopWorkspacesReply, MirrorGrowth } from '@protocol';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status } from '../ui';
import { useWorkspaces, WaitingChip } from '../workspaces/data';
import {
  dayValue,
  GROWTH_HINT,
  growthStatus,
  metricName,
  neverRead,
  tokenHint,
  totalLine,
  waiting,
} from '../workspaces/workspaces-text';

/**
 * Each product's numbers in the app (docs/desktop-port.md §3, wave 2), read only: whether the browser can read them
 * and why not, and the last two weeks day by day. A day that could not be read says "no reading" with its reason,
 * never 0. The product API's token stays in the browser's vault: the app is told only whether one is saved.
 */
export function GrowthView({ active }: ViewProps) {
  const { loaded, change, notes } = useWorkspaces(active);
  return (
    <Page wide>
      <header className="ws-head">
        <h1>Numbers</h1>
        <p className="muted">{GROWTH_HINT}</p>
      </header>
      <Status
        loaded={loaded}
        empty={reply =>
          reply.mirror && reply.mirror.growth.length === 0
            ? 'No workspace has a product yet. Add one under Product, then its numbers show here.'
            : null
        }>
        {reply => (
          <>
            {notes(reply)}
            {(reply.mirror?.growth ?? []).map(growth => (
              <Numbers
                key={growth.workspaceId}
                growth={growth}
                reply={reply}
                readNow={() =>
                  void change(
                    { kind: 'growth-read', workspaceId: growth.workspaceId },
                    undefined,
                    'Asked the browser to read them now.',
                  )
                }
              />
            ))}
          </>
        )}
      </Status>
    </Page>
  );
}

function Numbers({
  growth,
  reply,
  readNow,
}: {
  growth: MirrorGrowth;
  reply: DesktopWorkspacesReply;
  readNow: () => void;
}) {
  const workspace = reply.mirror?.workspaces.find(item => item.id === growth.workspaceId);
  const product = reply.mirror?.products.find(item => item.workspaceId === growth.workspaceId);
  const title = [workspace?.name, product?.name && product.name !== workspace?.name ? product.name : '']
    .filter(Boolean)
    .join(' · ');
  const pending = waiting(reply, item => item.kind === 'growth-read' && item.workspaceId === growth.workspaceId);
  const days = growth.metrics[0]?.days.map(day => day.date) ?? [];
  // Nothing read yet: the status line says why once, with no table of "no reading" under it
  const empty = neverRead(growth);
  // Why a day reads "no reading", said once each under the table (not only on hover)
  const reasons = [
    ...new Set(
      growth.metrics.flatMap(metric => metric.days.filter(day => day.value === null).map(day => dayValue(day).why)),
    ),
  ];
  return (
    <Section title={title || growth.workspaceId}>
      <Row label={growthStatus(growth)} hint={growth.hasApi ? (tokenHint(growth) ?? undefined) : undefined}>
        {pending ? <WaitingChip /> : null}
        {growth.hasApi ? (
          <button type="button" className="ghost" disabled={pending} onClick={readNow}>
            Read now
          </button>
        ) : null}
      </Row>
      {growth.sources
        .filter(source => source.source !== 'product')
        .map(source => (
          <Row
            key={source.source}
            label={metricName(source.source)}
            hint={source.status === 'connected' ? 'Connected' : `Not connected: ${source.reasonText}`}
          />
        ))}
      {growth.metrics.length && !empty ? (
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead>
              <tr>
                <th scope="col">Number</th>
                <th scope="col">Two weeks</th>
                {days.map(day => (
                  <th key={day} scope="col">
                    {day.slice(5)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {growth.metrics.map(metric => (
                <tr key={`${metric.source}:${metric.metric}`}>
                  <th scope="row">{metricName(metric.metric)}</th>
                  <td className={metric.total === null ? 'ws-no-reading' : ''}>{totalLine(metric)}</td>
                  {metric.days.map(day => {
                    const shown = dayValue(day);
                    return (
                      <td
                        key={day.date}
                        className={day.value === null ? 'ws-no-reading' : ''}
                        title={shown.why || undefined}>
                        {shown.text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {reasons.length && !empty ? (
        <ul className="ws-why" aria-label="Why there is no reading">
          {reasons.map(reason => (
            <li key={reason}>No reading: {reason}</li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

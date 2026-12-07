import { Clock, Pencil, SendHorizontal, X } from 'lucide-react';
import { Icon } from '../icons';
import { queuedLabel } from './queue';
import type { Queued } from './queue';

/**
 * His messages waiting for Ava to finish (#271), above the box: each can be changed or removed, and "Send now" stops
 * her and sends them at once.
 */
export function QueuedList({
  items,
  working,
  onEdit,
  onRemove,
  onSendNow,
}: {
  items: Queued[];
  working: boolean;
  onEdit: (item: Queued) => void;
  onRemove: (item: Queued) => void;
  onSendNow: () => void;
}) {
  if (!items.length) return null;
  return (
    <section className="queued" aria-label="Waiting to send">
      <div className="queued-head">
        <Icon icon={Clock} size={13} />
        <span>{working ? 'Sends when Ava is done' : 'Sending…'}</span>
        <span className="composer-gap" />
        {working ? (
          <button type="button" className="ghost small" onClick={onSendNow} title="Stop Ava and send these now">
            <Icon icon={SendHorizontal} size={13} />
            Send now
          </button>
        ) : null}
      </div>
      <ul>
        {items.map(item => (
          <li key={item.id} className="queued-item">
            <span className="queued-text" title={item.text}>
              {queuedLabel(item)}
            </span>
            <button
              type="button"
              className="ghost small"
              aria-label="Change this message"
              title="Change it (↑ in an empty box does this too)"
              onClick={() => onEdit(item)}>
              <Icon icon={Pencil} size={13} />
            </button>
            <button
              type="button"
              className="ghost small"
              aria-label="Remove this message"
              title="Remove it"
              onClick={() => onRemove(item)}>
              <Icon icon={X} size={13} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

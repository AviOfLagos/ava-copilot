import { BookOpen, Hand, ListChecks, PanelRight, User, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Icon } from '../icons';
import type { ChatContext, ContextItem } from './context';
import { contextEmpty } from './context';

/**
 * The chat's context pane on the right (direction B, issue #419): what Ava used for this answer, the people and tasks
 * the chat touched, and what waits for his click. Only reads; the requests themselves are answered in the thread.
 */

function Section({
  title,
  icon,
  items,
  tone,
}: {
  title: string;
  icon: LucideIcon;
  items: ContextItem[];
  tone?: 'hold';
}) {
  if (!items.length) return null;
  return (
    <section className="ctx-section" aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {items.map(item => (
          <li key={item.title} className={`ctx-card${tone === 'hold' ? ' ctx-card-hold' : ''}`}>
            <Icon icon={icon} size={14} />
            <span>
              {item.title}
              <small>{item.detail}</small>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ContextPane({ context, onClose }: { context: ChatContext; onClose: () => void }) {
  return (
    <aside className="ctx-pane" aria-label="Context">
      <div className="ctx-head">
        <Icon icon={PanelRight} size={14} />
        <span>Context</span>
        <button type="button" className="ghost icon" aria-label="Hide context" title="Hide context" onClick={onClose}>
          <Icon icon={X} size={14} />
        </button>
      </div>
      <div className="ctx-body">
        <Section title="Waits for you" icon={Hand} items={context.waiting} tone="hold" />
        <Section title="Used in this answer" icon={BookOpen} items={context.used} />
        <Section title="People" icon={User} items={context.people} />
        <Section title="Tasks" icon={ListChecks} items={context.tasks} />
        {contextEmpty(context) ? (
          <p className="muted ctx-empty">
            What Ava reads for an answer, and the people and tasks it touches, show here.
          </p>
        ) : null}
      </div>
    </aside>
  );
}

import { useEffect, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { t } from '@extension/i18n';
import { db } from '@extension/storage';
import type { AgentProfile } from '@extension/storage';
import { Button } from '../components/ui/button';
import { useLive } from '../hooks/useLive';
import type { PanelApi } from '../registry';

/** How long the Undo of an agent Ava just created stays on screen (#37). */
export const CREATED_TOAST_MS = 30_000;

/** The agents Ava created and switched on that are still young enough to undo, newest last. */
export function freshAgents(agents: readonly AgentProfile[], now: number): AgentProfile[] {
  return agents
    .filter(agent => agent.madeByAva && now - agent.createdAt < CREATED_TOAST_MS)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** "Created X · Undo": what the panel shows when Ava makes an agent from a chat or by voice. Undo deletes it. */
export function CreatedAgentToasts({ api }: { api: Pick<PanelApi, 'request'> }) {
  const agents = useLive(() => db.agents.filter(agent => agent.madeByAva === true).toArray(), [], [] as AgentProfile[]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const fresh = freshAgents(agents, now);
  if (!fresh.length) return null;
  return (
    <div className="flex flex-col gap-2 px-2.5 pt-2" data-agent-created>
      {fresh.map(agent => (
        <CreatedToast key={agent.id} agent={agent} api={api} />
      ))}
    </div>
  );
}

function CreatedToast({ agent, api }: { agent: AgentProfile; api: Pick<PanelApi, 'request'> }) {
  const [state, setState] = useState<'ready' | 'undone'>('ready');
  const [error, setError] = useState('');
  const undo = async () => {
    setError('');
    try {
      await api.request({ type: 'agents_delete', id: agent.id });
      setState('undone');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };
  return (
    <div className="glass flex items-center gap-2 rounded-xl px-3 py-2.5 text-[12.5px]" role="status">
      <span className="min-w-0 flex-1 truncate">
        {state === 'undone' ? t('agents_created_undone', [agent.name]) : t('agents_created_toast', [agent.name])}
      </span>
      {state === 'ready' && (
        <Button size="sm" variant="glass" onClick={() => void undo()}>
          <Undo2 className="size-3.5" aria-hidden />
          {t('agents_created_undo')}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-destructive text-[12px]">
          {error}
        </p>
      )}
    </div>
  );
}

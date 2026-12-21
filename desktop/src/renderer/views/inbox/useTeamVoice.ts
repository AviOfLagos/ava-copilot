import { DESKTOP_AGENT_DM_ROUTES, agentDmThreadsReplySchema } from '@protocol';
import { useEffect, useRef } from 'react';
import type { SpeakHow } from '../../voice/useVoiceOut';
import { callView } from '../ui';
import { newAgentLines } from './team-text';

const EVERY_MS = 10_000;

/**
 * The agents' answers in their DMs, spoken only through the floor (#47, docs/team-plan.md §1): one voice at a time,
 * in its order, as captions when he chose Quiet. Only while answers are read aloud (`speaking()`); what was there when
 * the window opened is never spoken.
 */
export function useTeamVoice(
  speak: (lineId: string, words: string, how?: SpeakHow) => void,
  speaking: () => boolean,
): void {
  const seen = useRef<Map<string, number> | null>(null);
  const speakRef = useRef(speak);
  speakRef.current = speak;
  const speakingRef = useRef(speaking);
  speakingRef.current = speaking;
  useEffect(() => {
    let stopped = false;
    const read = () =>
      callView(DESKTOP_AGENT_DM_ROUTES.threads, {}, agentDmThreadsReplySchema)
        .then(({ threads }) => {
          if (stopped) return;
          const next = newAgentLines(threads, seen.current);
          seen.current = next.seen;
          if (!speakingRef.current()) return;
          for (const line of next.say) speakRef.current(line.id, line.text, { who: line.who, kind: line.kind });
        })
        // Ava Brain not there yet, or an older one without DMs: tried again on the next read
        .catch(() => {});
    void read();
    const timer = setInterval(() => void read(), EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);
}

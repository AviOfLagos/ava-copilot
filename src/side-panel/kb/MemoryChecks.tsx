import { useCallback, useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import { cn } from '@extension/ui';
import type { PanelApi } from '../registry';
import { BUTTON, HINT } from '../identity/AboutYouSettings';

/**
 * Settings › Memory › Is this still true? (issue #269): saved pages and notes not checked for a long time, and two
 * facts about the user that disagree, each as one plain question with one-click answers. The background finds them
 * (src/background/freshness) and applies the answers.
 */

type Fact = { id: string; text: string; updatedAt: number };
export type CheckCard =
  | { kind: 'stale'; id: string; itemId: string; title: string; url: string; since: number; days: number }
  | { kind: 'conflict'; id: string; facts: [Fact, Fact]; why: 'number' | 'one-answer' };

type Answer = 'still_true' | 'forget' | 'later' | 'keep_older' | 'keep_newer' | 'both';
type MessageKey = Parameters<typeof t>[0];

const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** The answers a card offers, the first the most likely. */
export function answersFor(card: CheckCard): { answer: Answer; label: MessageKey }[] {
  return card.kind === 'stale'
    ? [
        { answer: 'still_true', label: 'memory_check_still_true' },
        { answer: 'forget', label: 'memory_check_forget' },
        { answer: 'later', label: 'memory_check_later' },
      ]
    : [
        { answer: 'keep_newer', label: 'memory_check_keep_newer' },
        { answer: 'keep_older', label: 'memory_check_keep_older' },
        { answer: 'both', label: 'memory_check_both' },
      ];
}

function Card({ card, onAnswer, busy }: { card: CheckCard; onAnswer: (answer: Answer) => void; busy: boolean }) {
  return (
    <li className="flex flex-col gap-1.5 px-3 py-2">
      <div className="text-[13px] leading-snug">
        {t(card.kind === 'stale' ? 'memory_check_question' : 'memory_check_conflict_question')}
      </div>
      {card.kind === 'stale' ? (
        <div className={HINT}>
          {t('memory_check_stale_detail', [card.title, day(card.since), String(card.days)])}
          {card.url && (
            <>
              {' '}
              <a className="underline" href={card.url} target="_blank" rel="noreferrer">
                {t('memory_check_open')}
              </a>
            </>
          )}
        </div>
      ) : (
        <ul className={cn(HINT, 'flex flex-col gap-0.5')}>
          <li>
            {t('memory_check_older')} ({day(card.facts[0].updatedAt)}): {card.facts[0].text}
          </li>
          <li>
            {t('memory_check_newer')} ({day(card.facts[1].updatedAt)}): {card.facts[1].text}
          </li>
        </ul>
      )}
      <div className="flex flex-wrap gap-1.5">
        {answersFor(card).map(({ answer, label }, index) => (
          <button
            key={answer}
            type="button"
            disabled={busy}
            className={cn(BUTTON, 'h-7 px-2', index === 0 && 'bg-accent')}
            onClick={() => onAnswer(answer)}>
            {t(label)}
          </button>
        ))}
      </div>
    </li>
  );
}

export default function MemoryChecks({ api }: { api: PanelApi }) {
  const [cards, setCards] = useState<CheckCard[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const reply = await api.request<{ result: { cards: CheckCard[] } }>({ type: 'memory_checks' });
      setCards(reply.result.cards);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, [api]);

  useEffect(() => void load(), [load]);

  const answer = async (card: CheckCard, choice: Answer) => {
    setBusy(card.id);
    setProblem(null);
    try {
      await api.request({ type: 'memory_check_answer', cardId: card.id, answer: choice });
      await load();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <p className={cn(HINT, 'px-3 py-2.5')}>{t('memory_check_hint')}</p>
      {problem && <p className="text-destructive px-3 pb-2 text-[12px]">{problem}</p>}
      {cards && cards.length === 0 && <p className={cn(HINT, 'px-3 pb-2.5')}>{t('memory_check_none')}</p>}
      {cards && cards.length > 0 && (
        <ul aria-label={t('memory_check_title')} className="pb-1">
          {cards.map(card => (
            <Card key={card.id} card={card} busy={busy === card.id} onAnswer={choice => void answer(card, choice)} />
          ))}
        </ul>
      )}
    </>
  );
}

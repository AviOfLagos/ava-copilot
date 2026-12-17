import { useEffect, useMemo, useState } from 'react';
import { t } from '@extension/i18n';
import { awaitingReview, findSimilarSkill, mergeSkill, parseSkill, skillId, skillStore } from '@extension/storage';
import type { ParsedSkill } from '@extension/storage';
import { buttonClasses } from '../components/ui/button';
import SkillReviewCard from './SkillReviewCard';

interface TeachCardProps {
  // Resolves with the drafted skill as Markdown
  onDraft: () => Promise<string>;
  // The offer was answered: saved or dismissed; it is not shown again for this chat
  onDone: (saved: boolean) => void;
  isDarkMode?: boolean;
}

/**
 * Offered after a task that worked: "Save how I did this as a skill?". The drafted skill opens in the same review
 * card as an installed one, with its Markdown to edit; "Turn on" saves it.
 */
export default function TeachCard({ onDraft, onDone }: TeachCardProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // One skill per job (docs/skills.md): his skill that already does something similar, and what this one adds to it
  const [similar, setSimilar] = useState<{ id: string; base: number; changed: boolean; added: string[] } | null>(null);
  const [asNew, setAsNew] = useState(false);

  // The draft as the card reads it; an edit that does not parse keeps the last good reading and says why
  const parsed = useMemo((): { skill: ParsedSkill | null; problem: string | null } => {
    if (draft === null) return { skill: null, problem: null };
    try {
      return { skill: parseSkill(draft), problem: null };
    } catch (reason) {
      return { skill: null, problem: reason instanceof Error ? reason.message : String(reason) };
    }
  }, [draft]);

  useEffect(() => {
    const skill = parsed.skill;
    if (!skill) return;
    let live = true;
    void skillStore.all().then(all => {
      if (!live) return;
      const match = findSimilarSkill(
        skill,
        all.map(item => ({ ...item, awaitingReview: awaitingReview(item) })),
      );
      const existing = match ? all.find(item => item.id === match.id) : undefined;
      if (!existing) return setSimilar(null);
      try {
        const { skill: merged, changed } = mergeSkill(existing, skill);
        const before = new Set(existing.body.split('\n'));
        const added = merged.body.split('\n').filter(line => line.trim() && !before.has(line));
        setSimilar({ id: existing.id, base: existing.updatedAt, changed, added });
      } catch {
        // Too long to merge: it is saved as its own skill
        setSimilar(null);
      }
    });
    return () => {
      live = false;
    };
  }, [parsed.skill]);

  const box = 'glass rounded-2xl p-3 text-[13px]';
  const quiet = buttonClasses('glass', 'sm');
  const primary = buttonClasses('default', 'sm');

  const write = async () => {
    setBusy(true);
    setError(null);
    try {
      setDraft(await onDraft());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (draft === null) return;
    setError(null);
    try {
      if (similar && !asNew && parsed.skill) {
        // Ava's new tips go into the skill she already has for this job; the old version is kept
        const skill = await skillStore.merge(similar.id, parsed.skill, { base: similar.base, external: false });
        setSaved(skill.id);
        onDone(true);
        return;
      }
      const skill = await skillStore.save(draft, 'taught');
      setSaved(skill.id);
      onDone(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  if (saved) {
    return (
      <p role="status" className={`${box} mt-2`}>
        {t('skills_teach_saved', [saved])}
      </p>
    );
  }

  if (draft !== null) {
    const skill = parsed.skill;
    // A new skill of its own is offered only under another name: one with the same name is always updated
    const mayBeNew = Boolean(similar && skill && skillId(skill.name) !== similar.id);
    return (
      <div className="mt-2">
        {similar && (
          <section aria-label={t('skills_teach_similar_title')} className={`${box} mb-2`}>
            <p>
              {similar.changed
                ? t('skills_teach_similar', [similar.id])
                : t('skills_teach_similar_nothingNew', [similar.id])}
            </p>
            {similar.changed && !asNew && similar.added.length > 0 && (
              <pre className="text-muted-foreground mt-1.5 max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap">
                {similar.added
                  .slice(0, 40)
                  .map(line => `+ ${line}`)
                  .join('\n')}
              </pre>
            )}
            {mayBeNew && (
              <span className="mt-1.5 flex gap-1">
                <button
                  type="button"
                  className={asNew ? quiet : primary}
                  aria-pressed={!asNew}
                  onClick={() => setAsNew(false)}>
                  {t('skills_teach_similar_update', [similar.id])}
                </button>
                <button
                  type="button"
                  className={asNew ? primary : quiet}
                  aria-pressed={asNew}
                  onClick={() => setAsNew(true)}>
                  {t('skills_teach_similar_asNew')}
                </button>
              </span>
            )}
          </section>
        )}
        <SkillReviewCard
          skill={{
            id: skill ? skillId(skill.name) : '…',
            description: skill?.description ?? '',
            urls: skill?.urls ?? [],
            keywords: skill?.keywords ?? [],
            body: skill?.body ?? draft,
            external: false,
          }}
          error={error ?? parsed.problem}
          onTurnOn={() => void save()}
          onDiscard={() => onDone(false)}
          editor={
            <div>
              <label htmlFor="skill-draft" className="label-mono mb-1 block">
                {t('skills_teach_review')}
              </label>
              <textarea
                id="skill-draft"
                value={draft}
                onChange={event => setDraft(event.target.value)}
                rows={12}
                className="text-foreground focus:border-primary/50 w-full rounded-xl border bg-black/20 p-2.5 font-mono text-[11.5px] leading-relaxed outline-none"
              />
            </div>
          }
        />
      </div>
    );
  }

  return (
    <section aria-label={t('skills_teach_title')} className={`${box} mt-2`}>
      <div className="flex items-center justify-between gap-2">
        <span>{busy ? t('skills_teach_writing') : t('skills_teach_offer')}</span>
        <span className="flex shrink-0 gap-1">
          <button type="button" className={quiet} onClick={() => onDone(false)} disabled={busy}>
            {t('skills_teach_dismiss')}
          </button>
          <button type="button" className={primary} onClick={() => void write()} disabled={busy}>
            {t('skills_teach_button')}
          </button>
        </span>
      </div>
      {error && (
        <p role="alert" className="text-destructive mt-1 text-xs">
          {error}
        </p>
      )}
    </section>
  );
}

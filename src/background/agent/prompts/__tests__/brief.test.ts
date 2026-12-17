import { describe, expect, it } from 'vitest';
import { BRIEF_ANSWERS_RULE, briefAnswersOn } from '@src/shared/lib/protocol/brief';
import { DEFAULT_GENERAL_SETTINGS } from '@extension/storage';
import { buildBriefSection } from '../style';
import { NavigatorPrompt } from '../navigator';
import { PlannerPrompt } from '../planner';

describe('brief answers (#44)', () => {
  it('is on by default, and a record from before the setting reads as on', () => {
    expect(DEFAULT_GENERAL_SETTINGS.briefAnswers).toBe(true);
    expect(briefAnswersOn(undefined)).toBe(true);
    expect(briefAnswersOn({ stylePrompt: 'x' })).toBe(true);
    expect(briefAnswersOn({ briefAnswers: true })).toBe(true);
    expect(briefAnswersOn({ briefAnswers: false })).toBe(false);
  });

  it('adds the rule to the planner and navigator unless turned off', () => {
    const planner = (brief: boolean) =>
      String(new PlannerPrompt('', 'Ava', null, undefined, '', brief).getSystemMessage().content);
    expect(planner(true)).toContain(BRIEF_ANSWERS_RULE);
    expect(planner(false)).not.toContain(BRIEF_ANSWERS_RULE);
    // The default (no argument) is on
    expect(String(new PlannerPrompt().getSystemMessage().content)).toContain(BRIEF_ANSWERS_RULE);
    const navigator = (brief: boolean) =>
      String(new NavigatorPrompt(10, '', 'Ava', null, undefined, '', brief).getSystemMessage().content);
    expect(navigator(true)).toContain(BRIEF_ANSWERS_RULE);
    expect(navigator(false)).not.toContain(BRIEF_ANSWERS_RULE);
  });

  it('says once which text it governs, and adds nothing when off', () => {
    expect(buildBriefSection(true, 'the answer')).toContain('Applies to the answer only.');
    expect(buildBriefSection(false, 'the answer')).toBe('');
  });
});

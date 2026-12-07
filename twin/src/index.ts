/**
 * Twin (docs/twin): learns how the user writes to each person, knows their people across apps, and predicts their
 * reply and next step. Everything a host uses comes from here.
 */
export { openTwin } from './twin';
export type { ImportReport, LiveMessage, SourceView, Twin, TwinOptions, TwinStatus } from './twin';
export { GROUPS, TwinError } from './types';
export type { Group, HandleKind, SeenContact, SeenHandle, Settings, TextGenerator } from './types';
export type { Importer, ImportInput, Emit } from './importers/input';
export type { HandleView, PersonView, Question } from './people/people';
export { ruleWords } from './people/people';
export type { LinkSignal } from './people/linker';
export type { StyleCard, Form } from './voice/card';
export { STYLE_ALGO } from './voice/card';
export type { ModelInfo } from './voice/models';
export type { LanguageLexicon } from './voice/lexicons';
export type { Similarity } from './voice/index';
export type { Draft, Guidance } from './predict/predict';
export type { Candidate, Example, Line, Predictor, ReplyRequest } from './predict/types';
export type { NextAction } from './predict/next';
export type { Waiting } from './predict/waiting';
export type { Sensitive } from './predict/sensitive';
export type { FeedbackHow, FeedbackInput, FeedbackKind, VersionStats } from './learn/feedback';
export type { SeenCounts } from './learn/seen';
export type { QuizRound, QuizStats } from './learn/quiz';

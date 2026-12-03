import type { TextGenerator } from '../types';
import type { StyleCard } from '../voice/card';
import type { Hit } from '../voice/index';

export interface Line {
  mine: boolean;
  text: string;
}

export interface ReplyRequest {
  // Who it is to: the person, or the chat as the app names it
  person?: number;
  chat?: string;
  platform?: string;
  // What they said (may be empty when the user starts the conversation)
  incoming: string;
  // The lines before it, oldest first
  context?: Line[];
  // What the user wants said, when they gave it ("tell her I'll be late")
  ask?: string;
  signal?: AbortSignal;
}

export interface Candidate {
  text: string;
  predictor: string;
  // 0..1 after ranking
  score: number;
}

export interface Example {
  // What was being answered; left out when it is someone else's words and the reader is a cloud model
  incoming: string | null;
  reply: string;
}

/** What a predictor is given. */
export interface PredictInput {
  personId: number | null;
  name: string | null;
  group: string | null;
  card: StyleCard | null;
  rules: string[];
  incoming: string;
  ask: string;
  context: Line[];
  // The user's answers in similar moments, best first
  hits: Hit[];
  // Null when there is no model, or it is a cloud one the user has not allowed for this person
  generator: TextGenerator | null;
  signal?: AbortSignal;
}

/** A plug-in point (docs/twin/architecture.md): something that proposes what the user would say. */
export interface Predictor {
  name: string;
  predict(input: PredictInput): Promise<Candidate[]>;
}

/**
 * The parts of the `about-you` record that are not single memories: his current goals and what Ava noticed lately
 * (src/storage/lib/identity/memory.ts).
 */
export interface Goal {
  id: string;
  text: string;
  source: 'user' | 'reflection';
}

const list = <T>(value: unknown): T[] =>
  Array.isArray(value) ? (value.filter(item => item && typeof item === 'object') as T[]) : [];

export const goalsOf = (value: Record<string, unknown>): Goal[] =>
  list<Goal>(value.goals).filter(goal => typeof goal.id === 'string' && typeof goal.text === 'string');
export const insightsOf = (value: Record<string, unknown>): { id: string; text: string }[] =>
  list<{ id: string; text: string }>(value.insights).filter(item => typeof item.text === 'string');

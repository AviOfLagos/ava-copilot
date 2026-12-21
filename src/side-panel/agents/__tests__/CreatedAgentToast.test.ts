import { describe, expect, it, vi } from 'vitest';
import type { AgentProfile } from '@extension/storage';

vi.mock('webextension-polyfill', () => ({ default: {} }));
const { freshAgents, CREATED_TOAST_MS } = await import('../CreatedAgentToast');

const agent = (over: Partial<AgentProfile>) => ({ id: 'a', name: 'A', createdAt: 1000, ...over }) as AgentProfile;

describe('freshAgents', () => {
  it('keeps only agents Ava made that are young enough to undo', () => {
    const now = 1000 + CREATED_TOAST_MS - 1;
    const list = [
      agent({ id: 'new', madeByAva: true }),
      agent({ id: 'old', madeByAva: true, createdAt: 0 }),
      agent({ id: 'mine' }),
    ];
    expect(freshAgents(list, now).map(a => a.id)).toEqual(['new']);
  });
});

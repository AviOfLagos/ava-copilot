import { describe, expect, it } from 'vitest';
import type { InboxItem } from '@extension/storage';
import { approvalAlert, approvalLine, whoAsks } from '../who';

const item = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: 'a|1',
  source: 'system',
  externalId: '1',
  kind: 'approval',
  title: 'Send the weekly report?',
  body: 'a secret only the recipient should see',
  links: [],
  priority: 'normal',
  status: 'unread',
  snoozeUntil: null,
  workspaceId: null,
  agentId: null,
  runId: null,
  approval: { requestId: 'r1', action: 'checkin' },
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe('whoAsks', () => {
  it('names the agent when its name is known', () => {
    expect(whoAsks(item({ agentId: 'ag1', source: 'agent:ag1' }), 'Research')).toBe('Research');
  });
  it('says an agent, a routine or Ava otherwise', () => {
    expect(whoAsks(item({ agentId: 'ag1', source: 'agent:ag1' }))).toBe('An agent');
    expect(whoAsks(item({ source: 'workflow:w1' }))).toBe('A routine');
    expect(whoAsks(item())).toBe('Ava');
  });
});

describe('approvalAlert', () => {
  it('says who needs his OK, what for and what the choices are, never the body', () => {
    const alert = approvalAlert(item());
    expect(alert.title).toBe('Ava needs your OK');
    expect(alert.message).toContain('Send the weekly report?');
    expect(alert.message).toContain('Approve or decline');
    expect(alert.message).not.toContain('secret');
  });
  it('offers "allow every time" only when the item can be answered that way', () => {
    const alert = approvalAlert(item({ approval: { requestId: 'r1', action: 'checkin', always: true } }));
    expect(alert.message).toContain('allow every time');
  });
  it('sends him to the chat when a chat waits on him', () => {
    const alert = approvalAlert(item({ approval: { requestId: 'thread:t1', action: 'open_thread' } }), 'Research');
    expect(alert.title).toBe('Research needs you in a chat');
    expect(alert.message).toContain('open the chat');
  });
  it('keeps a long title short', () => {
    expect(approvalAlert(item({ title: 'x'.repeat(500) })).message.length).toBeLessThan(260);
  });
});

describe('approvalLine', () => {
  it('says who, what and where to click', () => {
    const line = approvalLine(item());
    expect(line).toBe('Ava needs your OK: Send the weekly report. Click the alert on your screen to answer.');
    expect(line).not.toContain('secret');
  });
  it('speaks as the agent when its voice already says its name', () => {
    expect(approvalLine(item({ agentId: 'ag1' }), 'Research', true)).toMatch(/^I need your OK: /);
  });
  it('says a chat waits', () => {
    const line = approvalLine(item({ approval: { requestId: 'thread:t1', action: 'open_thread' } }));
    expect(line).toContain('needs you in a chat');
  });
});

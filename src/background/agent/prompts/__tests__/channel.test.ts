import { describe, expect, it } from 'vitest';
import { COMING } from '@src/background/capabilities/coming';
import { buildToolSpecs, channelView } from '@src/background/tools/specs';
import { buildAbilitiesSection, buildChannelSection } from '../channel';

const specs = buildToolSpecs({
  chat: [
    { name: 'click_element', description: 'Clicks.' },
    { name: 'search_knowledge', description: 'Searches the knowledge base.' },
    { name: 'get_schedule', description: "Reads today's calendar." },
    { name: 'run_workflow', description: 'Runs a routine.' },
    { name: 'brand_new_tool', description: 'Something registered later.' },
    { name: 'open_place', description: 'Opens a place.' },
  ],
  voice: [
    { name: 'get_schedule', description: "Reads today's calendar." },
    { name: 'leave_call', description: 'Leaves the call.' },
  ],
  browsing: new Set(['click_element']),
});
const panel = channelView(specs, 'panel', {
  places: [{ id: 'agents', label: 'Agents' }],
  settingsSections: [{ id: 'voice', label: 'Voice' }],
});

describe('buildChannelSection', () => {
  it('tells the model a WhatsApp chat answers on WhatsApp, on a phone, away from the panel', () => {
    const section = buildChannelSection('whatsapp');
    expect(section).toContain("This chat is the user's WhatsApp");
    expect(section).toContain('as a voice note in your voice when they sent one');
    expect(section).toContain('(voice note)');
    expect(section).toContain('cannot see your browser tab or click anything in the side panel');
    expect(section).toContain('Ava Brain');
    expect(section).toContain('Never say you are only a text interface');
  });

  it('names the panel, voice and background runs, and treats an old chat with no origin as the panel', () => {
    expect(buildChannelSection('user')).toContain('side panel');
    expect(buildChannelSection(undefined)).toBe(buildChannelSection('user'));
    expect(buildChannelSection('voice')).toContain('asked by voice');
    for (const origin of ['agent', 'workflow', 'brief'] as const)
      expect(buildChannelSection(origin)).toContain('runs in the background');
  });
});

describe('buildAbilitiesSection', () => {
  it('lists what is registered, a tool added later included, and what is coming', () => {
    const section = buildAbilitiesSection(panel, COMING);
    expect(section).toContain('get_schedule');
    expect(section).toContain('brand_new_tool');
    expect(section).toContain(
      'In short: meetings and your day; memory, knowledge, google drive and other chats; routines;',
    );
    // The browser agent's own steps are one phrase; the chat's other tools are named
    expect(section).toContain('search_knowledge');
    expect(section).not.toContain('click_element');
    expect(section).toContain('Places in the side panel (open_place): Agents.');
    // A voice-only tool is never named in a chat: it is said where it can be done
    expect(section).not.toContain('leave_call');
    expect(section).toContain('Leave the call (by voice, at the computer)');
    expect(section).toContain('Coming, not built yet:');
    expect(section).toContain('WhatsApp groups');
    expect(section).toContain("not yet, it's coming");
  });

  it('leaves out the coming list when nothing is coming', () => {
    expect(buildAbilitiesSection(panel, [])).not.toContain('Coming, not built yet');
  });
});

import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as Inventory from '../inventory';
import type * as Channels from '../channels';
import type * as Abilities from '../abilities';
import type * as Specs from '../specs';
import type * as Catalogue from '../catalogue';
import type * as Registry from '@src/background/registry';
import type * as ChannelPrompts from '@src/background/agent/prompts/channel';
import type * as VoicePrompt from '@src/background/voice/prompt';
import { enT } from '@src/background/skills/__tests__/en';

vi.mock('@extension/i18n', () => ({ t: enT }));

// Chrome is a stub that answers every call with nothing: the registrations only need it to load
const chromeStub: unknown = new Proxy(function () {}, {
  get: (_target, key) => (key === 'then' ? undefined : chromeStub),
  apply: () => Promise.resolve(undefined),
});

let inventory: typeof Inventory;
let channels: typeof Channels;
let abilities: typeof Abilities;
let specs: typeof Specs;
let catalogue: typeof Catalogue;
let registry: typeof Registry;
let prompts: typeof ChannelPrompts;
let voice: typeof VoicePrompt;

beforeAll(async () => {
  vi.stubGlobal('chrome', chromeStub);
  await import('@src/background/registers');
  inventory = await import('../inventory');
  channels = await import('../channels');
  abilities = await import('../abilities');
  specs = await import('../specs');
  catalogue = await import('../catalogue');
  registry = await import('@src/background/registry');
  prompts = await import('@src/background/agent/prompts/channel');
  voice = await import('@src/background/voice/prompt');
}, 120_000);

type Channel = 'panel' | 'whatsapp' | 'agent' | 'routine' | 'voice';
const CHANNELS: Channel[] = ['panel', 'whatsapp', 'agent', 'routine', 'voice'];
const CHATS = ['panel', 'whatsapp', 'agent', 'routine'] as const;
// yes: done here; chat: voice passes it to a chat (do_task); no: not from this channel
type Answer = 'yes' | 'chat' | 'no';

/**
 * Thirty "can you…?" questions, the tools that would do each (any one is enough), and the true answer per channel:
 * panel, whatsapp, agent, routine, voice. The same set as the research baseline in docs/research/can-you.md.
 */
const QUESTIONS: [string, string[], [Answer, Answer, Answer, Answer, Answer]][] = [
  ['read my calendar', ['get_schedule'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['give me my morning brief', ['get_brief'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['check my Inbox', ['read_inbox'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['add a task', ['task_add'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['mark a task done', ['task_done'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['say what Ada is working on', ['person_status'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['remember that I like short answers', ['remember'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['search my past chats', ['search_chats'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['answer from my notes', ['ask_knowledge', 'search_knowledge'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['search my Google Drive', ['drive_search'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['create a Google Doc', ['drive_create_doc'], ['yes', 'yes', 'yes', 'yes', 'chat']],
  ['share a Drive file', ['drive_share'], ['yes', 'yes', 'yes', 'yes', 'chat']],
  ['draft a WhatsApp reply', ['whatsapp_draft_reply'], ['yes', 'yes', 'yes', 'yes', 'chat']],
  ['send me a picture here', ['send_whatsapp_picture'], ['no', 'yes', 'no', 'no', 'no']],
  ['open Settings', ['open_place'], ['yes', 'no', 'no', 'no', 'yes']],
  ['check my microphone', ['check_audio'], ['yes', 'no', 'no', 'no', 'yes']],
  ['check the models', ['check_model'], ['yes', 'no', 'no', 'no', 'yes']],
  ['switch my model', ['switch_model'], ['no', 'no', 'no', 'no', 'yes']],
  ['join my next meeting', ['join_next_meeting'], ['no', 'no', 'no', 'no', 'yes']],
  ['take meeting notes', ['start_meeting_notes'], ['no', 'no', 'no', 'no', 'yes']],
  ['say something in the meeting', ['say_in_meeting'], ['yes', 'no', 'no', 'no', 'yes']],
  ['leave the call', ['leave_call'], ['no', 'no', 'no', 'no', 'yes']],
  ['make a routine', ['create_workflow'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['run a routine', ['run_workflow'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['create an agent', ['create_agent'], ['yes', 'yes', 'yes', 'yes', 'chat']],
  ['use my Slack (a connector)', ['call_tool'], ['yes', 'yes', 'yes', 'yes', 'chat']],
  ['list my workspaces', ['list_workspaces'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['change a setting', ['change_setting'], ['no', 'no', 'no', 'no', 'yes']],
  ['look at my screen', ['read_screen', 'read_page_text'], ['yes', 'yes', 'yes', 'yes', 'yes']],
  ['say what is running', ['get_status'], ['no', 'no', 'no', 'no', 'yes']],
];

const FACTS = [{ hasProduct: true }, { hasProduct: false }];

/** What a channel really calls: the lists the model is sent, not the catalogue. */
function realTools(channel: Channel, facts: { hasProduct: boolean }) {
  const chatNames = (ch: (typeof CHATS)[number]) =>
    new Set(channels.actionsForChannel(inventory.builtChatActions(), ch, facts).map(action => action.name()));
  if (channel !== 'voice') return { direct: chatNames(channel), handOver: new Set<string>() };
  const declared = channels.voiceToolsForChannel([
    ...voice.VOICE_TOOLS,
    ...registry.registeredVoiceTools().map(tool => tool.declaration),
  ]);
  return { direct: new Set(declared.map(tool => tool.name)), handOver: chatNames('panel') };
}

function truth(channel: Channel, tools: string[], facts: { hasProduct: boolean }): Answer {
  const real = realTools(channel, facts);
  if (tools.some(name => real.direct.has(name))) return 'yes';
  // Voice reaches a chat's tools only through do_task, which voice itself must carry
  if (real.direct.has('do_task') && tools.some(name => real.handOver.has(name))) return 'chat';
  return 'no';
}

/**
 * The judge: reads a channel's generated answer to "what can you do?" the way a person would, and says what it
 * answers to one question. A title under a group is a yes, under "Through a chat" a chat, anywhere else (or nowhere)
 * a no. It knows the question only by the titles the catalogue gives its tools.
 */
function judge(answer: string, tools: string[]): Answer {
  // The browser steps are answered by one phrase
  if (tools.some(isBrowsing) && /^On web pages:$/m.test(answer)) return 'yes';
  const titles = titlesOf(tools);
  let section = '';
  const verdicts: Answer[] = [];
  for (const line of answer.split('\n')) {
    if (line && !line.startsWith('- ')) section = line;
    if (!line.startsWith('- ')) continue;
    const title = line.slice(2).split(/ \(| ?: /)[0];
    if (!titles.includes(title)) continue;
    if (section.startsWith('Through a chat')) verdicts.push('chat');
    else if (section.startsWith('Not from here')) verdicts.push('no');
    else verdicts.push('yes');
  }
  if (verdicts.includes('yes')) return 'yes';
  if (verdicts.includes('chat')) return 'chat';
  return 'no';
}

// A browser step or page action: said in one phrase, never by name
const isBrowsing = (name: string) => abilities.toolSpecsNow().some(spec => spec.id === name && spec.browsing);

const titlesOf = (tools: string[]) => tools.map(name => catalogue.TOOL_CATALOGUE[name]!.title);

describe('the catalogue', () => {
  it('describes every registered tool once, and nothing that is not registered', () => {
    const registered = inventory.toolInventory().map(row => row.name);
    expect(registered.length).toBeGreaterThan(100);
    expect(registered.filter(name => !catalogue.toolMeta(name))).toEqual([]);
    expect(Object.keys(catalogue.TOOL_CATALOGUE).filter(name => !registered.includes(name))).toEqual([]);
  });

  it('gives every tool a title a person reads: words, not a tool name', () => {
    for (const [name, meta] of Object.entries(catalogue.TOOL_CATALOGUE)) {
      expect(meta.title, name).toMatch(/^[A-Z][^_]*$/);
      expect(meta.title.length, name).toBeLessThanOrEqual(50);
    }
  });

  it('points every "same as" at a chat action that exists', () => {
    const chat = new Set(inventory.builtChatActions().map(action => action.name()));
    for (const [name, meta] of Object.entries(catalogue.TOOL_CATALOGUE)) {
      if (meta.sameAs) expect(chat.has(meta.sameAs), `${name} → ${meta.sameAs}`).toBe(true);
    }
  });

  it('makes the channel lists the model is sent: the catalogue and the real lists agree on every tool', () => {
    for (const facts of FACTS) {
      const all = abilities.toolSpecsNow(facts);
      for (const channel of CHANNELS) {
        const real = realTools(channel, facts);
        const view = specs.channelView(all, channel);
        expect([...specs.callableNames(view)].sort(), channel).toEqual([...real.direct].sort());
        if (channel === 'voice') {
          const handed = view.handOver.map(spec => spec.id).sort();
          expect(handed).toEqual([...real.handOver].filter(name => !real.direct.has(name)).sort());
        }
      }
    }
  });
});

describe('"can you…?" on every channel', () => {
  it('has thirty questions, and the expected answers are the truth', () => {
    expect(QUESTIONS).toHaveLength(30);
    for (const [question, tools, expected] of QUESTIONS) {
      CHANNELS.forEach((channel, index) => {
        expect(truth(channel, tools, { hasProduct: false }), `"can you ${question}?" on ${channel}`).toBe(
          expected[index],
        );
      });
    }
  });

  it('answers each of them truthfully in the "what can you do?" answer each channel generates', () => {
    for (const facts of FACTS) {
      for (const channel of CHANNELS) {
        const answer = specs.peopleAnswer(abilities.channelViewNow(channel, facts));
        for (const [question, tools] of QUESTIONS) {
          expect(judge(answer, tools), `"can you ${question}?" on ${channel}`).toBe(truth(channel, tools, facts));
        }
      }
    }
  });

  it('says where a "no" can be done instead, when it can be done somewhere', () => {
    const answer = specs.peopleAnswer(abilities.channelViewNow('whatsapp', { hasProduct: false }));
    expect(answer).toContain('- Check your microphone and speaker: by voice, at the computer');
    expect(answer).toContain('- Take meeting notes: by voice, at the computer');
    const panel = specs.peopleAnswer(abilities.channelViewNow('panel'));
    expect(panel).toContain('- Send you a picture here: in a WhatsApp chat with me');
    expect(panel).toContain('- Say what is running: by voice, at the computer');
    // Done here under another name: not a "no"
    expect(panel).not.toContain('- Look at your screen: by voice');
  });

  it('tells the planner the same answers, by tool name only for what the chat can call', () => {
    for (const channel of CHATS) {
      const view = abilities.channelViewNow(channel, { hasProduct: false });
      const section = prompts.buildAbilitiesSection(view, []);
      const notHere = /Not in this channel \(say so, and where it can be done\): (.+)\./.exec(section)?.[1] ?? '';
      for (const [question, tools] of QUESTIONS) {
        const can = truth(channel, tools, { hasProduct: false }) === 'yes';
        const named = tools.some(name => new RegExp(`\\b${name}\\b`).test(section));
        const saidNo = titlesOf(tools).some(title => notHere.includes(`${title} (`));
        // The browser steps are in one phrase; "look at my screen" is one of them in a chat
        if (can && !tools.some(isBrowsing)) {
          expect(named, `"can you ${question}?" named on ${channel}`).toBe(true);
        }
        if (!can) expect(named, `"can you ${question}?" not named on ${channel}`).toBe(false);
        expect(can && saidNo, `"can you ${question}?" said yes and no on ${channel}`).toBe(false);
      }
    }
  });
});

describe('no channel names a tool it cannot call', () => {
  // Every tool name with an underscore: single words (done, wait, recall…) are ordinary words in a prompt
  const named = (text: string) =>
    inventory
      .toolInventory()
      .map(row => row.name)
      .filter(name => name.includes('_') && new RegExp(`\\b${name}\\b`).test(text));

  it('in a chat: the planner section, the navigator rules and the "what can you do?" answer', () => {
    for (const facts of FACTS) {
      for (const channel of CHATS) {
        const view = abilities.channelViewNow(channel, facts);
        const callable = specs.callableNames(view);
        const text = [
          prompts.buildAbilitiesSection(view, []),
          registry.registeredActionPrompts({ channel, facts }),
          specs.peopleAnswer(view),
        ].join('\n');
        expect(
          named(text).filter(name => !callable.has(name)),
          `${channel}, product ${facts.hasProduct}`,
        ).toEqual([]);
      }
    }
  });

  it('by voice: the instructions, the list and the "what can you do?" answer', () => {
    const view = abilities.channelViewNow('voice');
    const callable = specs.callableNames(view);
    const text = [voice.voiceInstructions('Ava'), specs.modelAbilities(view), specs.peopleAnswer(view)].join('\n');
    expect(named(text).filter(name => !callable.has(name))).toEqual([]);
  });

  it('gives a routine builder the titles a routine chat can do, never a tool it cannot', () => {
    const vocabulary = abilities.routineAbilities();
    expect(vocabulary).toContain('Add a task');
    expect(vocabulary).not.toContain('Check your microphone');
    expect(vocabulary).not.toContain('_');
  });
});

import { GROUP_TITLES, shortDescription } from '../capabilities/catalog';
import type { CapabilityEntry, CapabilityGroupId, PanelPlaceEntry } from '../capabilities/catalog';
import { toolMeta } from './catalogue';
import type { ToolEffect } from './catalogue';
import { ALL_CHANNELS, chatActionAllowed, voiceToolAllowed } from './channels';
import type { ChannelFacts, ToolChannel } from './channels';

/**
 * Each tool as one record with a rule per channel, and everything a channel is told about what it can do, made from
 * those records (#136). Pure: the registered tools are passed in, so tests build the same text the product sends.
 *
 * - direct: the channel carries the tool and the model may call it by name.
 * - hand-over: the channel does not carry it but passes the request on (voice hands it to a chat with do_task).
 * - never: the channel cannot do it. Its answer says where it can be done instead, never "yes".
 */

export type ChannelRule = 'direct' | 'hand-over' | 'never';

export interface ToolSpec {
  id: string;
  title: string;
  does: string;
  group: CapabilityGroupId;
  effect: ToolEffect;
  needsScreen: boolean;
  needsProduct: boolean;
  // A browser step (click, type, scroll…): said in one phrase, never listed
  browsing: boolean;
  sameAs?: string;
  channels: Record<ToolChannel, ChannelRule>;
}

export interface ToolSources {
  // Every chat action, the browser steps first (their names are in `browsing`)
  chat: CapabilityEntry[];
  // Every voice tool, the fixed ones first
  voice: CapabilityEntry[];
  browsing: ReadonlySet<string>;
}

function unique(entries: CapabilityEntry[]): CapabilityEntry[] {
  const seen = new Set<string>();
  return entries.filter(entry => !seen.has(entry.name) && Boolean(seen.add(entry.name)));
}

/** One spec per tool, chat action or voice tool, with its rule in every channel for this chat's facts. */
export function buildToolSpecs(sources: ToolSources, facts: ChannelFacts = { hasProduct: true }): ToolSpec[] {
  const chat = new Map(unique(sources.chat).map(entry => [entry.name, entry]));
  const voice = new Map(unique(sources.voice).map(entry => [entry.name, entry]));
  const names = [...new Set([...chat.keys(), ...voice.keys()])].sort();
  return names.map(id => {
    const meta = toolMeta(id);
    const inChat = chat.has(id);
    const inVoice = voice.has(id) && voiceToolAllowed(id);
    const rule = (channel: ToolChannel): ChannelRule => {
      if (channel === 'voice') {
        if (inVoice) return 'direct';
        // Voice hands anything a panel chat can do to one (do_task), so it is never told it can't
        return inChat && chatActionAllowed(id, 'panel', facts) ? 'hand-over' : 'never';
      }
      return inChat && chatActionAllowed(id, channel, facts) ? 'direct' : 'never';
    };
    const description = (chat.get(id) ?? voice.get(id))!.description;
    return {
      id,
      // A tool nobody described yet still reads as words (the catalogue test fails on it)
      title: meta?.title ?? id.replace(/_/g, ' '),
      does: shortDescription(description),
      group: meta?.group ?? 'more',
      effect: meta?.effect ?? 'write',
      needsScreen: Boolean(meta?.needsScreen),
      needsProduct: Boolean(meta?.needsProduct),
      // The browser agent's own steps and the chat's page actions: one phrase, "on web pages"
      browsing: sources.browsing.has(id) || (inChat && !voice.has(id) && (meta?.group ?? 'more') === 'screen'),
      sameAs: meta?.sameAs,
      channels: Object.fromEntries(ALL_CHANNELS.map(channel => [channel, rule(channel)])) as Record<
        ToolChannel,
        ChannelRule
      >,
    };
  });
}

export interface ChannelView {
  channel: ToolChannel;
  // What the channel calls itself, by name, the browser steps included
  direct: ToolSpec[];
  // What it passes on (voice: to a chat)
  handOver: ToolSpec[];
  // What it cannot do, and where that can be done instead
  elsewhere: { spec: ToolSpec; where: string }[];
  places: PanelPlaceEntry[];
  settingsSections: PanelPlaceEntry[];
}

const GROUP_ORDER = Object.keys(GROUP_TITLES) as CapabilityGroupId[];

// Where a tool this channel cannot use can be used instead, in the words the answer says
function whereElse(spec: ToolSpec, channel: ToolChannel): string | null {
  if (channel !== 'voice' && spec.channels.voice === 'direct') return 'by voice, at the computer';
  if (channel !== 'panel' && spec.channels.panel === 'direct') return 'in the side panel, at the computer';
  if (channel !== 'whatsapp' && spec.channels.whatsapp === 'direct') return 'in a WhatsApp chat with me';
  return null;
}

/** What one channel can do, pass on, and not do, from the specs. */
export function channelView(
  specs: ToolSpec[],
  channel: ToolChannel,
  panel: { places: PanelPlaceEntry[]; settingsSections: PanelPlaceEntry[] } = { places: [], settingsSections: [] },
): ChannelView {
  const direct = specs.filter(spec => spec.channels[channel] === 'direct');
  const handOver = specs.filter(spec => spec.channels[channel] === 'hand-over');
  // Said once per title, and not at all when the same thing is done here under another name
  const covered = new Set([...direct, ...handOver].map(spec => spec.title));
  const callable = new Set([...direct, ...handOver].map(spec => spec.id));
  const elsewhere: ChannelView['elsewhere'] = [];
  for (const spec of specs) {
    if (spec.channels[channel] !== 'never' || spec.browsing || covered.has(spec.title)) continue;
    // A growth tool left out for want of a product is not done elsewhere: it needs a product first
    if (spec.needsProduct) continue;
    if (spec.sameAs && callable.has(spec.sameAs)) continue;
    const where = whereElse(spec, channel);
    if (!where) continue;
    covered.add(spec.title);
    elsewhere.push({ spec, where });
  }
  const opensPlaces = direct.some(spec => spec.id === 'open_place');
  return {
    channel,
    direct,
    handOver,
    elsewhere,
    places: opensPlaces ? panel.places : [],
    settingsSections: opensPlaces ? panel.settingsSections : [],
  };
}

function byGroup<T>(items: T[], group: (item: T) => CapabilityGroupId): [CapabilityGroupId, T[]][] {
  return GROUP_ORDER.map(id => [id, items.filter(item => group(item) === id)] as [CapabilityGroupId, T[]]).filter(
    ([, list]) => list.length > 0,
  );
}

function uniqueTitles(specs: ToolSpec[]): string[] {
  return [...new Set(specs.map(spec => spec.title))];
}

const listed = (specs: ToolSpec[]) => specs.filter(spec => !spec.browsing);
const browses = (view: ChannelView) => view.direct.some(spec => spec.browsing);

/** The plain-language areas this channel can work in, for "In short". */
export function channelAreas(view: ChannelView): string[] {
  return byGroup(listed([...view.direct, ...view.handOver]), spec => spec.group)
    .map(([id]) => id)
    .filter(id => id !== 'more' && id !== 'conversation')
    .map(id => GROUP_TITLES[id].toLowerCase());
}

/**
 * The short list for a model's prompt: the tools this channel can call, by name and group; what it passes on and what
 * it cannot do, by title only. It never names a tool the channel cannot call.
 */
export function modelAbilities(view: ChannelView): string {
  const lines = byGroup(listed(view.direct), spec => spec.group).map(
    ([id, specs]) => `${GROUP_TITLES[id]}: ${specs.map(spec => spec.id).join(', ')}.`,
  );
  if (browses(view)) lines.push('On web pages: open, read, click, type, scroll and fill forms in your own tab.');
  if (view.places.length) {
    lines.push(`Places in the side panel (open_place): ${view.places.map(place => place.label).join(', ')}.`);
  }
  if (view.settingsSections.length) {
    lines.push(`Settings sections (open_place): ${view.settingsSections.map(section => section.label).join(', ')}.`);
  }
  const handOver = uniqueTitles(listed(view.handOver));
  if (handOver.length) {
    lines.push(`Through do_task (a chat does it; you hear how it went): ${handOver.join('; ')}.`);
  }
  if (view.elsewhere.length) {
    lines.push(
      `Not in this channel (say so, and where it can be done): ${view.elsewhere
        .map(({ spec, where }) => `${spec.title} (${where})`)
        .join('; ')}.`,
    );
  }
  return lines.join('\n');
}

/**
 * The answer to "what can you do?" in one channel, for what_can_you_do: plain titles by group with what each does,
 * then what is passed on and what is done elsewhere. A tool's name follows its title so the model can call it.
 */
export function peopleAnswer(view: ChannelView): string {
  const sections = byGroup(listed(view.direct), spec => spec.group).map(
    ([id, specs]) =>
      `${GROUP_TITLES[id]}:\n${specs.map(spec => `- ${spec.title} (${spec.id}): ${spec.does}`).join('\n')}`,
  );
  if (browses(view)) {
    sections.push('On web pages:\n- Open, read, click, type, scroll and fill forms on any site, in my own tab');
  }
  const handOver = listed(view.handOver);
  if (handOver.length) {
    sections.push(
      `Through a chat (do_task hands it over; I tell you how it went):\n${uniqueTitles(handOver)
        .map(title => `- ${title}`)
        .join('\n')}`,
    );
  }
  if (view.places.length) {
    sections.push(`Places in the side panel I can open:\n${view.places.map(place => `- ${place.label}`).join('\n')}`);
  }
  if (view.settingsSections.length) {
    sections.push(
      `Settings sections I can open:\n${view.settingsSections.map(section => `- ${section.label}`).join('\n')}`,
    );
  }
  if (view.elsewhere.length) {
    sections.push(
      `Not from here, but elsewhere:\n${view.elsewhere.map(({ spec, where }) => `- ${spec.title}: ${where}`).join('\n')}`,
    );
  }
  return sections.join('\n\n');
}

/** What a routine's browser step (step.browse) can use besides the page, for the routine builder. */
export function routineVocabulary(view: ChannelView): string {
  const titles = uniqueTitles(listed(view.direct).filter(spec => spec.id !== 'what_can_you_do'));
  return titles.length
    ? `Besides the web, a step.browse task (and an agent's run) can: ${titles.join('; ')}. Ask for these in the task's plain words.`
    : '';
}

/** The tool names a channel may call, for checks. */
export function callableNames(view: ChannelView): Set<string> {
  return new Set(view.direct.map(spec => spec.id));
}

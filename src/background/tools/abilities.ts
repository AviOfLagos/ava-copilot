import { isEmptyProfile, productStore } from '@extension/storage';
import type { ThreadRecord } from '@extension/storage';
import { ActionBuilder } from '../agent/actions/builder';
import * as coreActionSchemas from '../agent/actions/schemas';
import type { AgentContext } from '../agent/types';
import type { CapabilityEntry } from '../capabilities/catalog';
import type { ChatModel } from '../llm/types';
import { createLogger } from '../log';
import { currentCapabilities } from '../capabilities/sources';
import { channelOfOrigin } from './channels';
import type { ChannelFacts, ToolChannel } from './channels';
import { buildToolSpecs, channelView, routineVocabulary } from './specs';
import type { ChannelView, ToolSources, ToolSpec } from './specs';

/**
 * The catalogue as it stands right now, from every registration, and one channel's view of it: what that channel
 * calls, passes on and cannot do. Every "what can you do" text a model or a person gets is made from these.
 */

const logger = createLogger('Tools');

// The browser agent's own steps (click, scroll, tabs…)
export const BROWSING: ReadonlySet<string> = new Set(
  Object.values(coreActionSchemas).flatMap(value => {
    const name = (value as { name?: unknown })?.name;
    return typeof name === 'string' ? [name] : [];
  }),
);

/**
 * Every chat action as a chat builds them (some are made by the builder itself, not registered), from a stand-in
 * context: making an action only wraps its handler. Null when that fails, and the registered list is used.
 */
function chatActionsNow(): CapabilityEntry[] | null {
  try {
    return new ActionBuilder({} as AgentContext, {} as ChatModel)
      .buildDefaultActions()
      .map(action => ({ name: action.name(), description: action.schema.description ?? '' }));
  } catch (error) {
    logger.warning('Chat actions could not be built for the catalogue; using the registered list', error);
    return null;
  }
}

/** Every registered tool, chat action and voice tool, as the catalogue reads them. */
export function toolSourcesNow(): ToolSources {
  const capabilities = currentCapabilities();
  return {
    chat: chatActionsNow() ?? capabilities.agentActions,
    voice: capabilities.groups.flatMap(group => group.entries),
    browsing: BROWSING,
  };
}

export function toolSpecsNow(facts: ChannelFacts = { hasProduct: true }): ToolSpec[] {
  return buildToolSpecs(toolSourcesNow(), facts);
}

/** One channel's view of the catalogue as it stands now. */
export function channelViewNow(channel: ToolChannel, facts: ChannelFacts = { hasProduct: true }): ChannelView {
  const capabilities = currentCapabilities();
  return channelView(buildToolSpecs(toolSourcesNow(), facts), channel, capabilities);
}

/** The view of a chat with this origin (the panel, WhatsApp, an agent, a routine). */
export function viewForOrigin(origin: ThreadRecord['origin'] | string | undefined, facts: ChannelFacts): ChannelView {
  return channelViewNow(channelOfOrigin(origin), facts);
}

/** What the chat's workspace has that a channel's tool list depends on: a product to act for. */
export async function productFacts(workspaceId: string | null | undefined): Promise<ChannelFacts> {
  const profile = await productStore.forWorkspace(workspaceId).catch(() => undefined);
  return { hasProduct: Boolean(profile && !isEmptyProfile(profile)) };
}

/** What a routine's browser step can use besides the web, for the routine builder (no product assumed). */
export function routineAbilities(): string {
  try {
    return routineVocabulary(channelViewNow('routine', { hasProduct: false }));
  } catch {
    // The routine is still written
    return '';
  }
}

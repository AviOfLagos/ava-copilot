import type { CapabilityGroupId } from '../capabilities/catalog';
import type { ToolChannel } from './channels';

/**
 * The one catalogue of Ava's tools (#136): every chat action and voice tool, described once in plain words. Each
 * channel's tool list (tools/channels.ts), its "what I can do" text for the model and the answer a person gets
 * (tools/answers.ts), the voice list and the routine builder's vocabulary are all made from it, so they cannot
 * disagree. A tool that is registered and has no row here fails a test (tools/__tests__/catalogue.test.ts).
 *
 * The title is what a person reads ("Add a task"), never the tool's name; the owner reads them in docs/tools.md.
 */

// The gate's words for what a tool does to the world (gate/review.ts decides each call; this only describes)
export type ToolEffect = 'read' | 'write' | 'send' | 'delete' | 'spend' | 'share';

export interface ToolMeta {
  title: string;
  group: CapabilityGroupId;
  effect: ToolEffect;
  // Only makes sense with the user at the screen, or speaks into a live call: not on WhatsApp, agents or routines
  needsScreen?: true;
  // A growth-team tool: with no product set for the chat's workspace it only says "no product", so it is not sent
  needsProduct?: true;
  // Offered in this channel only
  only?: ToolChannel;
  // A voice tool whose chat counterpart does the same thing: a chat that has the counterpart does not say it can't
  sameAs?: string;
}

const t = (title: string, group: CapabilityGroupId, effect: ToolEffect, extra: Partial<ToolMeta> = {}): ToolMeta => ({
  title,
  group,
  effect,
  ...extra,
});

const SCREEN = { needsScreen: true } as const;
const PRODUCT = { needsProduct: true } as const;
const WHATSAPP = { only: 'whatsapp' } as const;

export const TOOL_CATALOGUE: Record<string, ToolMeta> = {
  // Your screen and tabs. The browser steps (click, type, scroll…) are said in one phrase, never listed for people
  read_screen: t('Look at your screen', 'screen', 'read', { sameAs: 'read_page_text' }),
  list_tabs: t('List your open tabs', 'screen', 'read', { sameAs: 'find_tab' }),
  read_page: t('Read a page', 'screen', 'read', { sameAs: 'read_page_text' }),
  open_tab: t('Open a site or a search in a new tab', 'screen', 'read'),
  switch_tab: t('Bring a tab to the front', 'screen', 'read'),
  find_tab: t('Find a tab you already have open', 'screen', 'read'),
  list_frequent_sites: t('Know the sites you use most', 'screen', 'read'),
  read_page_text: t('Read a page', 'screen', 'read'),
  cache_content: t('Keep what a page showed so far', 'screen', 'read'),
  click_element: t('Click on a page', 'screen', 'write'),
  close_tab: t('Close a tab', 'screen', 'write'),
  done: t('Finish a task and answer', 'screen', 'read'),
  drag_and_drop: t('Drag and drop on a page', 'screen', 'write'),
  fill_form: t('Fill in a form', 'screen', 'write'),
  get_dropdown_options: t('Read the choices of a list on a page', 'screen', 'read'),
  go_back: t('Go back a page', 'screen', 'read'),
  go_to_url: t('Go to a web address', 'screen', 'read'),
  handle_dialog: t('Answer a pop-up on a page', 'screen', 'write'),
  hover_element: t('Point at something on a page', 'screen', 'read'),
  input_text: t('Type on a page', 'screen', 'write'),
  next_page: t('Scroll down a page', 'screen', 'read'),
  previous_page: t('Scroll up a page', 'screen', 'read'),
  scroll: t('Scroll a page', 'screen', 'read'),
  scroll_to_bottom: t('Scroll to the bottom of a page', 'screen', 'read'),
  scroll_to_percent: t('Scroll part of the way down a page', 'screen', 'read'),
  scroll_to_text: t('Scroll to some words on a page', 'screen', 'read'),
  scroll_to_top: t('Scroll to the top of a page', 'screen', 'read'),
  search_google: t('Search Google', 'screen', 'read'),
  select_dropdown_option: t('Pick from a list on a page', 'screen', 'write'),
  send_keys: t('Press keys on a page', 'screen', 'write'),
  wait: t('Wait a few seconds', 'screen', 'read'),

  // Tasks and agents
  run_browser_task: t('Do a task in your browser in the background', 'tasks', 'write'),
  do_task: t('Hand a request to a chat', 'tasks', 'write'),
  think: t('Think a hard question through', 'tasks', 'read'),
  get_status: t('Say what is running', 'tasks', 'read'),
  stop_tasks: t('Stop the running tasks', 'tasks', 'write'),
  list_agents: t('List your agents', 'tasks', 'read'),
  run_agent: t('Run one of your agents', 'tasks', 'write'),
  create_agent: t('Create an agent', 'tasks', 'write'),
  update_agent: t('Change an agent', 'tasks', 'write'),
  hand_to_agent: t('Hand a task to one of your agents', 'tasks', 'write'),
  install_skill: t('Install a skill from a link', 'tasks', 'write'),
  task_add: t('Add a task', 'tasks', 'write'),
  task_done: t('Mark a task done', 'tasks', 'write'),
  task_reopen: t('Reopen a task', 'tasks', 'write'),
  task_list: t('List your tasks', 'tasks', 'read'),
  task_assign: t('Give a task to someone', 'tasks', 'write'),
  task_move: t('Move a task to another workspace', 'tasks', 'write'),
  workspace_create: t('Create a workspace', 'tasks', 'write'),
  person_status: t('Say what someone is working on', 'tasks', 'read'),
  person_update: t('Note what someone said about their work', 'tasks', 'write'),
  // The growth team (docs/growth-team.md)
  update_product_profile: t("Change the product's profile", 'tasks', 'write'),
  add_channel: t("Add a channel to the product's list", 'tasks', 'write', PRODUCT),
  draft_follow_up: t('Draft a follow-up email', 'tasks', 'write', PRODUCT),
  draft_outreach: t('Draft a first email to someone', 'tasks', 'write', PRODUCT),
  make_link: t('Make a link to the product', 'tasks', 'write', PRODUCT),
  metrics_query: t("Read the product's numbers", 'tasks', 'read', PRODUCT),
  post_results: t('Say what each post brought', 'tasks', 'read', PRODUCT),
  propose_channel_test: t('Propose testing a channel', 'tasks', 'write', PRODUCT),
  queue_for_approval: t('Leave something for you to approve', 'tasks', 'write', PRODUCT),
  rank_channels: t('Rank the channels by what they brought', 'tasks', 'read', PRODUCT),
  read_feedback: t("Read the product's customer feedback", 'tasks', 'read', PRODUCT),
  request_beta_grant: t('Ask to give someone beta access', 'tasks', 'share', PRODUCT),
  request_spend: t('Ask to spend from the marketing budget', 'tasks', 'spend', PRODUCT),
  sort_feedback: t('Sort a piece of feedback', 'tasks', 'write', PRODUCT),
  stop_contact: t('Stop writing to someone', 'tasks', 'write', PRODUCT),

  // Meetings and your day
  get_brief: t('Give you the morning brief', 'meetings', 'read'),
  get_schedule: t('Read your calendar', 'meetings', 'read'),
  join_next_meeting: t('Join your next meeting', 'meetings', 'write', SCREEN),
  leave_call: t('Leave the call', 'meetings', 'write', SCREEN),
  end_call_for_everyone: t('End the call for everyone', 'meetings', 'write', SCREEN),
  ask_meeting: t('Answer about a meeting', 'meetings', 'read', SCREEN),
  start_meeting_notes: t('Take meeting notes', 'meetings', 'write', SCREEN),
  stop_meeting_notes: t('Stop the meeting notes', 'meetings', 'write', SCREEN),
  say_in_meeting: t('Speak in a meeting', 'meetings', 'send', SCREEN),
  stop_speaking_in_call: t('Stop speaking in the call', 'meetings', 'write', SCREEN),
  remove_ava_from_call: t('Take Ava out of the call', 'meetings', 'write', SCREEN),

  // Memory, knowledge, Google Drive and other chats
  remember_this: t('Save a page or a note to your knowledge', 'memory', 'write', { sameAs: 'save_to_knowledge' }),
  ask_knowledge: t('Answer from your notes and past meetings', 'memory', 'read', { sameAs: 'search_knowledge' }),
  search_chats: t('Search your past chats', 'memory', 'read'),
  read_chat: t('Read one of your chats', 'memory', 'read'),
  remember: t('Remember something about you', 'memory', 'write'),
  update_memory: t('Correct or forget something about you', 'memory', 'delete'),
  person_note: t('Note who someone is', 'memory', 'write'),
  where_are_we: t('Say where a workspace is at', 'memory', 'read', { sameAs: 'workspace_context' }),
  workspace_context: t('Say where a workspace is at', 'memory', 'read'),
  drive_search: t('Search your Google Drive', 'memory', 'read'),
  drive_read: t('Read a Google Drive file', 'memory', 'read'),
  drive_list: t('List a Google Drive folder', 'memory', 'read'),
  drive_create_doc: t('Create a Google Doc', 'memory', 'write'),
  drive_share: t('Share a Google Drive file', 'memory', 'share'),
  drive_save_to_knowledge: t('Save a Drive file to your knowledge', 'memory', 'write'),
  vocab_add: t('Learn how to write a name', 'memory', 'write'),
  recall: t('Search everything kept', 'memory', 'read'),
  look_up_graph: t('Look up a person or project you know', 'memory', 'read'),
  read_skill_section: t('Read part of a skill', 'memory', 'read'),
  save_to_knowledge: t('Save a page or a note to your knowledge', 'memory', 'write'),
  search_knowledge: t('Answer from your notes and past meetings', 'memory', 'read'),
  share_with_team: t('Share a memory with your team of agents', 'memory', 'share'),
  whatsapp_draft_reply: t('Draft a WhatsApp reply', 'memory', 'write'),
  whatsapp_read_chat: t('Read a WhatsApp chat', 'memory', 'read'),
  whatsapp_unread: t('Say which WhatsApp chats are unread', 'memory', 'read'),

  // Routines
  run_workflow: t('Run a routine', 'routines', 'write'),
  create_workflow: t('Make a routine', 'routines', 'write'),
  update_workflow: t('Change a routine', 'routines', 'write'),
  list_workflows: t('List your routines', 'routines', 'read'),

  // Inbox and confirm cards
  read_inbox: t('Read your Inbox', 'inbox', 'read'),
  manage_inbox: t('Mark or snooze an Inbox item', 'inbox', 'write'),
  read_confirm_cards: t('Read what waits for your click', 'inbox', 'read'),

  // Settings, the panel and checks
  what_can_you_do: t('Say what I can do', 'settings', 'read'),
  open_place: t('Open a page of the panel or Settings', 'settings', 'read', SCREEN),
  check_audio: t('Check your microphone and speaker', 'settings', 'read', SCREEN),
  check_model: t('Check the models', 'settings', 'read', SCREEN),
  switch_model: t('Switch a model', 'settings', 'write', SCREEN),
  change_setting: t('Change a setting', 'settings', 'write'),
  set_personality: t('Switch my personality', 'settings', 'write'),
  set_listening_mode: t('Turn listening on or off', 'settings', 'write'),
  list_personalities: t('List the personalities', 'settings', 'read'),
  list_connectors: t('List your connectors', 'settings', 'read'),
  list_workspaces: t('List your workspaces', 'settings', 'read'),
  call_tool: t('Use your connectors, like Slack or GitHub', 'settings', 'send'),
  request_tool: t('Ask for a tool I do not have', 'settings', 'write'),
  set_up_connection: t('Set up a connection', 'settings', 'write'),

  // This conversation
  end_conversation: t('End the voice conversation', 'conversation', 'write'),
  whatsapp_message: t('Send someone a WhatsApp message', 'conversation', 'send'),
  send_whatsapp_picture: t('Send you a picture here', 'conversation', 'send', WHATSAPP),
  send_whatsapp_file: t('Send you a file here', 'conversation', 'send', WHATSAPP),
  whatsapp_guests: t('List who may talk to me here', 'conversation', 'read', WHATSAPP),
  whatsapp_groups: t('List the WhatsApp groups I am in', 'conversation', 'read', WHATSAPP),
};

/** A tool's row; undefined for a tool nobody described yet (the catalogue test fails on it). */
export function toolMeta(name: string): ToolMeta | undefined {
  return Object.prototype.hasOwnProperty.call(TOOL_CATALOGUE, name) ? TOOL_CATALOGUE[name] : undefined;
}

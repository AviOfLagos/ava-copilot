/**
 * The Help page's words, as plain data so they are easy to change (docs/desktop-port.md §3, Help). "How do I…" keeps
 * the extension's list (`src/side-panel/help/HelpView.tsx`, `help_<id>_q` in public/_locales/en) in its words and
 * order; each answer says where it is in this app, or, for what only the browser can do, where it is in the panel.
 * The rest comes from docs/desktop-app.md, docs/desktop-port.md §1 and the site's Ava Brain and WhatsApp steps.
 */

export interface HelpTask {
  // The extension's id for it (help_<id>_q)
  id: string;
  q: string;
  // Where it is in this app
  where: string;
  // The view that does it here; none when it is only in the browser, or until its view is registered
  view?: string;
  // Only the browser does it: `where` is the panel's place
  browser?: boolean;
  // A wave 2 view that may not be in this build yet: shown with `fallback` until it is registered
  fallback?: string;
  // Where `fallback` points in this app, if anywhere
  fallbackView?: string;
}

// "Hey Ava": the extension follows the assistant's name; the app's Help keeps the default
export const PHRASE = 'Hey Ava';

export const TASKS: HelpTask[] = [
  {
    id: 'task',
    q: 'Get something done in the browser',
    where: 'Chat › type it in the box. Ava opens your browser for the steps that need a page.',
    view: 'chat',
  },
  {
    id: 'voice',
    q: 'Talk instead of typing',
    where: `In the browser: the microphone button at the top of the panel, or say “${PHRASE}”`,
    browser: true,
  },
  { id: 'wake', q: `Turn on “${PHRASE}”`, where: 'In the browser: Settings › Voice', browser: true },
  {
    id: 'notes',
    q: 'Take notes on a call',
    where: 'In the browser: Meetings › Take notes, or Alt+Shift+M on the call',
    browser: true,
  },
  {
    id: 'call',
    q: 'Leave or end a Google Meet call',
    where: `In the browser: say “${PHRASE}, leave the call” or “end the call”`,
    browser: true,
  },
  {
    id: 'pastmeeting',
    q: 'Find what was said in a meeting',
    where: 'Meetings › the meeting › Ask',
    view: 'meetings',
    fallback: 'Knowledge › search, or in the browser: Meetings › the meeting › Ask',
    fallbackView: 'knowledge',
  },
  { id: 'calendar', q: 'Connect Google Calendar', where: 'Connections › Calendar', view: 'connections' },
  { id: 'ask', q: 'Ask about past chats, meetings and saved pages', where: 'Knowledge › search', view: 'knowledge' },
  {
    id: 'save',
    q: 'Save a page to memory',
    where: `In the browser: Knowledge base › Save this page, or say “${PHRASE}, remember this”`,
    browser: true,
  },
  {
    id: 'skill',
    q: 'Teach it a way of doing something',
    where: 'Skills',
    view: 'skills',
    fallback: 'In the browser: after a task, Save as skill. Manage them from the profile menu › Skills',
  },
  {
    id: 'find',
    q: 'Find an old chat',
    where: 'In the browser: Menu › search, by its title or anything said in it',
    browser: true,
  },
  {
    id: 'manage',
    q: 'Rename, pin, archive or delete a chat',
    where: 'In the browser: Menu › the ⋯ next to the chat',
    browser: true,
  },
  { id: 'models', q: 'Change the AI models or API keys', where: 'Models', view: 'models' },
  { id: 'cap', q: 'Limit what it spends a day', where: 'Models › Spending today › Cost cap', view: 'models' },
  {
    id: 'confirm',
    q: 'Choose what asks before it happens',
    where: 'In the browser: Settings › Confirm before',
    browser: true,
  },
  {
    id: 'form',
    q: 'Fill in a form',
    where: 'Ask in chat: it fills what it knows and asks the rest in one card, in the browser',
    view: 'chat',
  },
  { id: 'popout', q: 'Open the copilot in its own window', where: 'This app is its own window: Chat', view: 'chat' },
  { id: 'today', q: 'See my day at a glance', where: 'In the browser: Menu › Today', browser: true },
  {
    id: 'workflows',
    q: 'Set up a routine that runs on its own',
    where: 'Workflows',
    view: 'workflows',
    fallback: 'In the browser: Workflows, from the drawer',
  },
  { id: 'inbox', q: 'See what needs my attention', where: 'Inbox', view: 'inbox' },
  { id: 'agents', q: 'Give a task to a sub-agent', where: 'Agents', view: 'agents' },
  {
    id: 'connectors',
    q: 'Connect Slack, Gmail or another tool',
    where: 'Connections › Connectors',
    view: 'connections',
  },
  {
    id: 'defaultWorkspace',
    q: 'Set a default workspace',
    where: 'Workspaces',
    view: 'workspaces',
    fallback: 'In the browser: Profile menu › Workspaces',
  },
  { id: 'readAloud', q: 'Get answers read aloud', where: 'Settings › Voice › Read answers aloud', view: 'settings' },
];

export const SEARCH = {
  label: 'What do you want to do?',
  none: 'Nothing matches. Try other words, or just ask in chat.',
};
export const GO = 'Take me there';

export const SECTIONS = {
  about: 'What this app does',
  tasks: 'How do I…',
  working: 'What’s working',
  together: 'How it fits together',
  browser: 'What stays in the browser',
  keys: 'Keyboard shortcuts',
};

export const ABOUT: string[] = [
  'The Ava app is Ava on your Mac. Chat with her here: Ava Brain answers with your own model, even with the browser closed.',
  'Inbox, Tasks, People, Knowledge, Models, Connections, Keys and Agents are the same as in the extension, and so are your settings: both read and change them in Ava Brain, so a change in one shows in the other.',
  'Nothing is sent, posted, bought or deleted, and Ava is given no new access, without your click.',
];

export const TOGETHER: { title: string; body: string }[] = [
  {
    title: 'Ava Brain',
    body: 'A small program on this Mac that holds Ava: her model and its key (in the Keychain), memory, tasks, approvals, agents, WhatsApp and connections. It listens only on this Mac, at 127.0.0.1. This app starts it and shows how it is.',
  },
  {
    title: 'The Ava Copilot extension',
    body: 'Ava’s hands in the browser. It is paired with Ava Brain through a one-time code (in the panel: Settings › Ava Brain), and does the steps that need a page. When the browser is closed, those steps wait and every other kind of answer still comes from Ava Brain.',
  },
  {
    title: 'WhatsApp',
    body: 'Linked in Connections › WhatsApp: scan the code with your phone (WhatsApp › Settings › Linked devices). Then write to Ava in your own “Message yourself” chat. Ava Brain answers your written messages even with the browser closed; voice notes, pictures and files wait for the browser. This Mac has to be on.',
  },
  {
    title: 'Settings',
    body: 'One set, in Ava Brain. The newer change wins. Keys and sign-ins are never copied between the two: a key reaches Ava Brain only when you add it here.',
  },
];

// docs/desktop-port.md §1, "Browser-only"
export const BROWSER_ONLY: { title: string; body: string }[] = [
  { title: 'Reading pages and clicking on them', body: 'Ask in chat: the extension does the steps on your tabs.' },
  {
    title: 'Recording a tab, a meeting or a call',
    body: 'The browser lets only Ava’s extension record a tab. Meeting notes made there show here once saved.',
  },
  { title: `“${PHRASE}” and listening in the background`, body: 'Wake word and ambient listening run in the browser.' },
  { title: 'Signing in on a site', body: 'Sign-ins stay in your browser’s tabs; this app never holds them.' },
  { title: 'Page rules', body: 'Which sites Ava may read or act on is set in the panel: Settings › Privacy.' },
];

export const SHORTCUTS: { keys: string; what: string }[] = [
  { keys: 'Enter', what: 'Send your message' },
  { keys: 'Shift+Enter', what: 'A new line in your message' },
  { keys: 'Esc', what: 'Close the menu when the window is narrow' },
  { keys: 'Alt+Shift+M', what: 'Take notes on a call (in the browser)' },
];

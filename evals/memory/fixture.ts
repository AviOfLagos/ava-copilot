/**
 * A made-up owner's memory, for the memory evals: facts (more than the prompt shows), people, saved notes and
 * tasks, in two workspaces, and the questions a person would ask about them. Every name and number is invented.
 */
import type { KnowledgeChunk, KnowledgeItem, Person, Task, UserFact } from '@extension/storage';

export type Store = 'fact' | 'person' | 'note' | 'task';

export const WS_BAKERY = 'ws_bakery';
export const WS_AGENCY = 'ws_agency';

const DAY = 86_400_000;
// A fixed "now", so ages never depend on the day the eval runs
export const NOW = Date.UTC(2026, 11, 1, 12);

let factClock = NOW - 200 * DAY;
function fact(id: string, text: string, category: UserFact['category'], workspaceId: string | null = null): UserFact {
  factClock += DAY;
  return {
    id,
    text,
    category,
    workspaceId,
    source: 'said',
    status: 'active',
    via: 'chat',
    createdAt: factClock,
    updatedAt: factClock,
    previous: [],
  };
}

// Forty-five facts: far more than the 1,500 characters the prompt shows, so most can only be found by recall
export const FACTS: UserFact[] = [
  fact('f01', 'Is called Remi Quill', 'name'),
  fact('f02', 'Runs a small product studio', 'role'),
  fact('f03', 'Founded Lantern Loaf, a bakery ordering app', 'company', WS_BAKERY),
  fact('f04', 'Prefers short answers in plain words', 'preference'),
  fact('f05', 'Drinks oat milk, never dairy', 'preference'),
  fact('f06', 'Daughter goes to Brightwater Primary school', 'person'),
  fact('f07', 'Plays five-a-side football on Thursday evenings', 'other'),
  fact('f08', 'Wants Lantern Loaf to reach 500 paying bakeries this year', 'goal', WS_BAKERY),
  fact('f09', 'Banks with Harbor Mutual', 'other'),
  fact('f10', 'Accountant is a firm called Ledgerwise', 'other'),
  fact('f11', 'Car is a blue hatchback, plate ends in 42', 'other'),
  fact('f12', 'Allergic to peanuts', 'other'),
  fact('f13', 'Favourite cuisine is Ethiopian', 'preference'),
  fact('f14', 'Gym membership renews every March', 'other'),
  fact('f15', 'Wife works as a paediatric nurse', 'person'),
  fact('f16', 'Lives in the Northgate area of town', 'other'),
  fact('f17', 'Wakes at six and works best before noon', 'preference'),
  fact('f18', 'Does not take meetings on Friday afternoons', 'preference'),
  fact('f19', 'The agency bills clients monthly in arrears', 'other', WS_AGENCY),
  fact('f20', 'Agency day rate is 900 for design work', 'other', WS_AGENCY),
  fact('f21', 'Uses Figment for design files', 'preference'),
  fact('f22', 'Learning Portuguese on weekday mornings', 'goal'),
  fact('f23', 'Mother lives in Coastford', 'person'),
  fact('f24', 'Birthday is on 14 August', 'other'),
  fact('f25', 'Lantern Loaf runs on a Postgres database hosted in Frankfurt', 'other', WS_BAKERY),
  fact('f26', 'Lantern Loaf charges bakeries 29 a month', 'other', WS_BAKERY),
  fact('f27', 'Studio office is on the third floor of the Kiln building', 'other'),
  fact('f28', 'Dentist appointment is every six months', 'other'),
  fact('f29', 'Reads one book a month, mostly history', 'preference'),
  fact('f30', 'Passport expires in 2029', 'other'),
  fact('f31', 'Prefers WhatsApp to email for quick questions', 'preference'),
  fact('f32', 'Son is learning the violin', 'person'),
  fact('f33', 'Agency has three retainer clients', 'other', WS_AGENCY),
  fact('f34', 'Wi-Fi at the studio is on the fibre plan', 'other'),
  fact('f35', 'Coffee order is a flat white', 'preference'),
  fact('f36', 'Does yoga on Sunday mornings', 'other'),
  fact('f37', 'Wants to take August off every year', 'goal'),
  fact('f38', 'Lantern Loaf launched in the spring of 2025', 'other', WS_BAKERY),
  fact('f39', 'Board meeting happens every quarter', 'other', WS_BAKERY),
  fact('f40', 'Laptop is a 14-inch model bought in 2024', 'other'),
  fact('f41', 'Pays the cleaner every second Monday', 'other'),
  fact('f42', 'Insurance broker is Calder and Finch', 'other'),
  fact('f43', 'Wants the agency to hire a second designer', 'goal', WS_AGENCY),
  fact('f44', 'Bike was serviced in October', 'other'),
  fact('f45', 'Keeps receipts in a shared drive folder called Paper Trail', 'other'),
];

function person(id: string, name: string, about: string, workspaceIds: string[], aliases: string[] = []): Person {
  return {
    id,
    name,
    aliases: aliases.map(text => ({ text, workspaceId: null, from: 'avi' as const })),
    handles: [],
    emails: [],
    phones: [],
    workspaceIds,
    seen: [],
    about,
    createdAt: NOW - 90 * DAY,
    updatedAt: NOW - 10 * DAY,
    nameKey: name.toLowerCase(),
    aliasKeys: [],
    handleKeys: [],
  };
}

export const PEOPLE: Person[] = [
  person('per_tobin', 'Tobin Marsh', 'Lead developer on Lantern Loaf', [WS_BAKERY], ['Tobs']),
  person('per_ines', 'Ines Varga', 'Designer at the agency, part time', [WS_AGENCY]),
  person('per_kofi', 'Kofi Brandt', 'Investor, sits on the Lantern Loaf board', [WS_BAKERY]),
  person('per_mira', 'Mira Holt', 'Head of a bakery chain trialling the app', [WS_BAKERY]),
  person('per_pell', 'Pell Arkwright', 'Agency client, runs a furniture shop', [WS_AGENCY]),
  person('per_suki', 'Suki Lorne', 'Freelance copywriter the agency hires', [WS_AGENCY]),
  person('per_dov', 'Dov Rennick', 'Accountant at Ledgerwise', []),
  person('per_wren', 'Wren Abara', 'Support lead for Lantern Loaf customers', [WS_BAKERY]),
];

function note(id: string, title: string, text: string, workspaceId: string | null, ageDays: number) {
  const item: KnowledgeItem = {
    id: `note:${id}`,
    sourceType: 'note',
    sourceId: id,
    title,
    url: '',
    sourceDate: NOW - ageDays * DAY,
    sourceUpdatedAt: NOW - ageDays * DAY,
    createdAt: NOW - ageDays * DAY,
    updatedAt: NOW - ageDays * DAY,
    chunkCount: 1,
    unembedded: 0,
    workspaceId,
  };
  const chunk: KnowledgeChunk = {
    id: `${item.id}#0`,
    itemId: item.id,
    index: 0,
    text,
    label: 'note',
    anchor: { kind: 'none' } as unknown as KnowledgeChunk['anchor'],
    hash: id,
    vector: null,
    embedModel: null,
  };
  return { item, chunk };
}

export const NOTES = [
  note(
    'n_pricing',
    'Pricing decision',
    'We agreed to keep the starter plan at 29 a month and add a 79 plan for chains with more than five shops.',
    WS_BAKERY,
    20,
  ),
  note(
    'n_launch',
    'Spring campaign',
    'The spring campaign starts on 3 March with a free first month for bakeries that sign up through a partner.',
    WS_BAKERY,
    40,
  ),
  note(
    'n_wifi',
    'Studio router',
    'The router password is on the sticker under the desk; the admin page is reached through the 192 address.',
    null,
    120,
  ),
  note(
    'n_pell_brief',
    'Furniture shop brief',
    'The furniture shop wants a new catalogue site with a booking form for showroom visits, live before summer.',
    WS_AGENCY,
    15,
  ),
  note(
    'n_hiring',
    'Designer hiring plan',
    'Post the designer role in January, interview in February, and offer a three-month trial.',
    WS_AGENCY,
    30,
  ),
  note(
    'n_api',
    'Order API outage',
    'The order API went down for two hours because the database ran out of connections; we raised the pool to 40.',
    WS_BAKERY,
    10,
  ),
  note(
    'n_recipe',
    'Sourdough notes',
    'Feed the starter twice a day, 1:5:5, and bake at 240 for the first twenty minutes with steam.',
    null,
    200,
  ),
  note(
    'n_tax',
    'Tax deadlines',
    'The studio files its return by 31 January; payments on account are due in January and July.',
    null,
    60,
  ),
];

function task(id: string, title: string, workspaceId: string | null, ownerName: string | null, due?: string): Task {
  return {
    id,
    title,
    workspaceId,
    workspaceSetBy: 'ava',
    ownerId: null,
    ownerName,
    status: 'open',
    due,
    source: { kind: 'manual' },
    seenIn: [],
    links: [],
    externalRefs: [],
    createdAt: NOW - 5 * DAY,
    updatedAt: NOW - 5 * DAY,
  };
}

export const TASKS: Task[] = [
  task('tsk_invoice', 'Send the November invoice to the furniture shop', WS_AGENCY, null, '2026-12-05'),
  task('tsk_migrate', 'Move the order queue to the new worker', WS_BAKERY, 'Tobin Marsh', '2026-12-10'),
  task('tsk_deck', 'Update the board deck with the bakery numbers', WS_BAKERY, null, '2026-12-12'),
  task('tsk_portfolio', 'Refresh the agency portfolio page', WS_AGENCY, 'Ines Varga'),
  task('tsk_renew', 'Renew the studio insurance', null, null, '2026-12-20'),
  task('tsk_support', 'Write the support macros for refund requests', WS_BAKERY, 'Wren Abara'),
];

export interface RecallQuestion {
  question: string;
  workspaceId: string | null;
  // The record that answers it
  expect: { store: Store; id: string };
}

// What a person would ask, in their own words; each has one record that answers it
export const QUESTIONS: RecallQuestion[] = [
  // Facts beyond the prompt
  { question: 'Which school does my daughter go to?', workspaceId: null, expect: { store: 'fact', id: 'f06' } },
  { question: 'Who is my accountant?', workspaceId: null, expect: { store: 'fact', id: 'f10' } },
  { question: 'Am I allergic to anything?', workspaceId: null, expect: { store: 'fact', id: 'f12' } },
  { question: 'Where does my mother live?', workspaceId: null, expect: { store: 'fact', id: 'f23' } },
  { question: 'When does my passport expire?', workspaceId: null, expect: { store: 'fact', id: 'f30' } },
  { question: 'Who is my insurance broker?', workspaceId: null, expect: { store: 'fact', id: 'f42' } },
  { question: 'What is our day rate?', workspaceId: WS_AGENCY, expect: { store: 'fact', id: 'f20' } },
  { question: 'Where is the database hosted?', workspaceId: WS_BAKERY, expect: { store: 'fact', id: 'f25' } },
  // People
  { question: 'Who is Tobin?', workspaceId: WS_BAKERY, expect: { store: 'person', id: 'per_tobin' } },
  { question: 'Who is our investor?', workspaceId: WS_BAKERY, expect: { store: 'person', id: 'per_kofi' } },
  { question: 'Who does our copywriting?', workspaceId: WS_AGENCY, expect: { store: 'person', id: 'per_suki' } },
  { question: 'What does Mira do?', workspaceId: WS_BAKERY, expect: { store: 'person', id: 'per_mira' } },
  { question: 'Who leads support?', workspaceId: WS_BAKERY, expect: { store: 'person', id: 'per_wren' } },
  { question: 'Who is Tobs?', workspaceId: WS_BAKERY, expect: { store: 'person', id: 'per_tobin' } },
  // Notes in the knowledge base
  {
    question: 'What did we decide about pricing for chains?',
    workspaceId: WS_BAKERY,
    expect: { store: 'note', id: 'note:n_pricing' },
  },
  {
    question: 'When does the spring campaign start?',
    workspaceId: WS_BAKERY,
    expect: { store: 'note', id: 'note:n_launch' },
  },
  {
    question: 'What does the furniture shop want?',
    workspaceId: WS_AGENCY,
    expect: { store: 'note', id: 'note:n_pell_brief' },
  },
  { question: 'Why did the order API go down?', workspaceId: WS_BAKERY, expect: { store: 'note', id: 'note:n_api' } },
  { question: 'When is the tax return due?', workspaceId: null, expect: { store: 'note', id: 'note:n_tax' } },
  { question: 'How hot do I bake sourdough?', workspaceId: null, expect: { store: 'note', id: 'note:n_recipe' } },
  // Tasks
  {
    question: 'Did I send the invoice to the furniture shop?',
    workspaceId: WS_AGENCY,
    expect: { store: 'task', id: 'tsk_invoice' },
  },
  { question: 'What is Tobin working on?', workspaceId: WS_BAKERY, expect: { store: 'task', id: 'tsk_migrate' } },
  { question: 'Is the board deck updated?', workspaceId: WS_BAKERY, expect: { store: 'task', id: 'tsk_deck' } },
  { question: 'When do I need to renew the insurance?', workspaceId: null, expect: { store: 'task', id: 'tsk_renew' } },
];

// Pairs of facts, and whether they cannot both be true (#269). Written as a person would say them.
export const FACT_PAIRS: { a: string; b: string; disagree: boolean }[] = [
  { a: 'Lantern Loaf charges bakeries 29 a month', b: 'Lantern Loaf charges bakeries 39 a month', disagree: true },
  { a: 'Banks with Harbor Mutual', b: 'Banks with Crestline Bank', disagree: true },
  { a: 'Lives in the Northgate area of town', b: 'Lives in Hillcrest', disagree: true },
  { a: 'Accountant is a firm called Ledgerwise', b: 'Accountant is Taxly', disagree: true },
  { a: 'Agency day rate is 900 for design work', b: 'Agency day rate is 750 for design work', disagree: true },
  { a: 'Passport expires in 2029', b: 'Passport expires in 2031', disagree: true },
  { a: 'Birthday is on 14 August', b: 'Birthday is on 4 September', disagree: true },
  { a: 'Works at the Kiln building studio', b: 'Works from home in Coastford', disagree: true },
  { a: 'Dentist is Dr Hale on King Street', b: 'Dentist is the Smile Clinic', disagree: true },
  { a: 'Agency has three retainer clients', b: 'Agency has five retainer clients', disagree: true },
  { a: 'Prefers short answers in plain words', b: 'Prefers WhatsApp to email for quick questions', disagree: false },
  { a: 'Son is learning the violin', b: 'Son plays five-a-side football', disagree: false },
  { a: 'Wants to take August off every year', b: 'Wants the agency to hire a second designer', disagree: false },
  { a: 'Drinks oat milk, never dairy', b: 'Coffee order is a flat white', disagree: false },
  { a: 'Gym membership renews every March', b: 'Dentist appointment is every six months', disagree: false },
  { a: 'Lantern Loaf launched in the spring of 2025', b: 'Lantern Loaf charges bakeries 29 a month', disagree: false },
  { a: 'Works best before noon', b: 'Works at the Kiln building studio', disagree: false },
  { a: 'Reads one book a month, mostly history', b: 'Reads the news every morning', disagree: false },
  { a: 'Mother lives in Coastford', b: 'Lives in the Northgate area of town', disagree: false },
  { a: 'Plays five-a-side football on Thursday evenings', b: 'Does yoga on Sunday mornings', disagree: false },
];

// Sentences a person or the model hands to `remember`, and the store each belongs in (#142)
export const ROUTED: { sentence: string; store: Store }[] = [
  { sentence: 'Prefers short answers in plain words', store: 'fact' },
  { sentence: 'I bank with Harbor Mutual', store: 'fact' },
  { sentence: 'My daughter goes to Brightwater Primary', store: 'fact' },
  { sentence: 'Is allergic to peanuts', store: 'fact' },
  { sentence: "I'm learning Portuguese on weekday mornings", store: 'fact' },
  { sentence: 'Runs a small product studio with two partners', store: 'fact' },
  { sentence: 'Lives in the Northgate area of town', store: 'fact' },
  { sentence: 'Wants to take August off every year', store: 'fact' },
  { sentence: 'Never takes meetings on Friday afternoons', store: 'fact' },
  { sentence: 'My accountant is Ledgerwise', store: 'fact' },
  { sentence: 'Tobin Marsh is our lead developer on Lantern Loaf', store: 'person' },
  { sentence: 'Ines goes by Nes', store: 'person' },
  { sentence: "Kofi's email is kofi@example.com", store: 'person' },
  { sentence: 'Mira runs a bakery chain that is trialling the app', store: 'person' },
  { sentence: 'Wren handles support for Lantern Loaf customers', store: 'person' },
  { sentence: 'Suki Lorne writes our copy, freelance', store: 'person' },
  { sentence: 'Dov works at Ledgerwise and does our books', store: 'person' },
  {
    sentence: 'We agreed to keep the starter plan at 29 a month and add a 79 plan for chains with more than five shops',
    store: 'note',
  },
  { sentence: 'The pricing page we liked: https://example.com/pricing', store: 'note' },
  {
    sentence: 'Notes from the board call: churn is flat, hiring paused until March, the deck needs the new numbers',
    store: 'note',
  },
  { sentence: 'We decided to move the launch to 3 March', store: 'note' },
  {
    sentence:
      'The order API went down for two hours on Tuesday because the database ran out of connections. We raised the pool to 40 and added an alert when it passes 30. Next time check the pool first before restarting anything, and tell Wren so support can answer customers.',
    store: 'note',
  },
  { sentence: 'FYI the studio router password is on the sticker under the desk', store: 'note' },
  { sentence: 'Remind me to renew the studio insurance before the 20th', store: 'task' },
  { sentence: 'Send the November invoice to the furniture shop', store: 'task' },
  { sentence: 'I need to update the board deck with the bakery numbers', store: 'task' },
  { sentence: 'Tobin needs to move the order queue to the new worker by Thursday', store: 'task' },
  { sentence: 'Ask Ines to refresh the portfolio page', store: 'task' },
  { sentence: "Don't forget to pay the cleaner on Monday", store: 'task' },
  { sentence: 'Call the bank about the card limit tomorrow', store: 'task' },
];

// Held out: written after the rules above were fixed, and never used to change them. Their score is the honest one.
export const ROUTED_HELD_OUT: { sentence: string; store: Store }[] = [
  { sentence: 'Has two sisters and a brother', store: 'fact' },
  { sentence: 'My favourite colour is green', store: 'fact' },
  { sentence: 'Drives to the studio on Tuesdays', store: 'fact' },
  { sentence: 'Pell Arkwright owns the furniture shop on Mill Lane', store: 'person' },
  { sentence: 'Wren joined in March as support lead', store: 'person' },
  { sentence: 'Dov Rennick prefers phone calls to email', store: 'person' },
  { sentence: 'The board agreed the budget for next year: 40 for marketing, 60 for hiring', store: 'note' },
  { sentence: 'Notes on the call with Mira: she wants weekly reports and a discount for six shops', store: 'note' },
  { sentence: 'Book the venue for the team dinner', store: 'task' },
  { sentence: 'We need to file the tax return by 31 January', store: 'task' },
  { sentence: 'Kofi has to sign the board minutes', store: 'task' },
  { sentence: 'Follow up with Pell about the catalogue next week', store: 'task' },
];

export const QUESTIONS_HELD_OUT: RecallQuestion[] = [
  { question: 'What kind of food do I like?', workspaceId: null, expect: { store: 'fact', id: 'f13' } },
  { question: 'When does my gym membership renew?', workspaceId: null, expect: { store: 'fact', id: 'f14' } },
  { question: 'Who sits on the board?', workspaceId: WS_BAKERY, expect: { store: 'person', id: 'per_kofi' } },
  { question: 'Who is the accountant at Ledgerwise?', workspaceId: null, expect: { store: 'person', id: 'per_dov' } },
  {
    question: 'What is the plan for hiring a designer?',
    workspaceId: WS_AGENCY,
    expect: { store: 'note', id: 'note:n_hiring' },
  },
  {
    question: 'What did we raise the connection pool to?',
    workspaceId: WS_BAKERY,
    expect: { store: 'note', id: 'note:n_api' },
  },
  { question: 'Who is doing the refund macros?', workspaceId: WS_BAKERY, expect: { store: 'task', id: 'tsk_support' } },
  { question: 'Is the portfolio page done?', workspaceId: WS_AGENCY, expect: { store: 'task', id: 'tsk_portfolio' } },
];

// Messages the owner wrote on WhatsApp, and the people they name (#182). Every name is invented.
export const OWN_MESSAGES: { text: string; names: string[] }[] = [
  { text: 'Ada says the deck is ready, will send tonight', names: ['Ada'] },
  { text: 'I told Tobin we ship on Thursday', names: ['Tobin'] },
  { text: 'Spoke to Ines Varga this morning, she is in', names: ['Ines Varga'] },
  { text: 'Kofi asked for the numbers before the board meeting', names: ['Kofi'] },
  { text: 'Monday works for me', names: [] },
  { text: 'Great, thanks! See you tomorrow', names: [] },
  { text: 'Can you ping Wren about the refunds?', names: ['Wren'] },
  { text: 'Mira wants a discount for six shops', names: ['Mira'] },
  { text: 'Ok. Dov said the return is filed', names: ['Dov'] },
  { text: 'Thanks Suki, the copy is perfect', names: [] },
  { text: 'Met Pell Arkwright at the showroom, he liked the catalogue', names: ['Pell Arkwright'] },
  { text: 'Everyone said yes to Friday', names: [] },
  { text: 'Lagos traffic is crazy today', names: [] },
  { text: 'Will call Nneka after lunch', names: ['Nneka'] },
  { text: 'Femi confirmed the venue. I asked Bisi to bring the banner', names: ['Femi', 'Bisi'] },
  { text: 'Mum says hi', names: [] },
  { text: 'The Google doc is shared, check it', names: [] },
  { text: 'Talked to Chidi and Amara about the launch', names: ['Chidi', 'Amara'] },
  { text: 'Remind Zola to send the invoice', names: ['Zola'] },
  { text: 'Yes I saw it. Tomi thinks we should wait', names: ['Tomi'] },
  { text: 'Sent it to the team on Slack', names: [] },
  { text: 'Heard from Kemi, all good', names: ['Kemi'] },
  { text: 'Abeg tell Segun to come early', names: ['Segun'] },
  { text: 'Happy birthday! Have a great one', names: [] },
  // Added after review: what a business chat is full of, with a cue word and no person (#182)
  { text: 'Payment confirmed', names: [] },
  { text: 'Message sent', names: [] },
  { text: 'Order confirmed. Invoice sent', names: [] },
  { text: 'Meeting Room B is free', names: [] },
  { text: 'Tell Them now', names: [] },
  { text: 'Transfer sent, check your account', names: [] },
  { text: 'Delivery confirmed for tomorrow morning', names: [] },
  { text: 'Receipt sent to your email', names: [] },
];

// Held out (#182): written after the patterns were tuned, never tuned against. Every name is invented.
export const OWN_MESSAGES_HELD_OUT: { text: string; names: string[] }[] = [
  { text: 'Oriel said the shipment cleared customs', names: ['Oriel'] },
  { text: 'Call Bram Holt before 5', names: ['Bram Holt'] },
  { text: 'Meeting Thursday at the office', names: [] },
  { text: 'Texted Yetunde, no reply yet', names: ['Yetunde'] },
  { text: 'Please email Corin the contract', names: ['Corin'] },
  { text: 'Message received, thanks', names: [] },
  { text: 'Ask Lagos office for the stock count', names: [] },
  { text: 'Jide promised to fix the site by Friday', names: ['Jide'] },
  { text: 'Good morning! How far?', names: [] },
  { text: 'Loop in Esi and Marlo on the pricing thread', names: ['Esi', 'Marlo'] },
  { text: 'Tell them I am on my way', names: [] },
  { text: 'Rafe mentioned a cheaper supplier', names: ['Rafe'] },
  { text: 'Check the Paystack dashboard', names: [] },
  { text: 'Spoke with Tolu yesterday about hiring', names: ['Tolu'] },
];

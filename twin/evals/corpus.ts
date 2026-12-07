import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A made-up person's exports, written to disk in the apps' own formats, with the truth kept beside them: who is who,
 * how the user really writes to each kind of person, and replies held back to test drafts against
 * (docs/twin/evaluation.md). Everything here is invented; nothing is, or is taken from, a real conversation.
 */

export type Rel = 'friend' | 'family' | 'work' | 'customer';
export const ME = 'Dayo Bello';

/** A repeatable random source: the same seed gives the same corpus on every machine. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = [
  'Tunde',
  'Ada',
  'Chidi',
  'Bisi',
  'Ngozi',
  'Emeka',
  'Funke',
  'Kemi',
  'Segun',
  'Yemi',
  'Amaka',
  'Ife',
  'Tolu',
  'Uche',
  'Zainab',
  'Musa',
  'Halima',
  'Kunle',
  'Sade',
  'Femi',
  'Nkechi',
  'Obinna',
  'Lola',
  'Dele',
  'Bola',
  'Ibrahim',
  'Aisha',
  'Chika',
  'Ebuka',
  'Simi',
  'Wale',
  'Tobi',
  'Dami',
  'Kelechi',
  'Ronke',
  'Gbenga',
  'Hauwa',
  'Jide',
  'Lanre',
  'Mariam',
];
const LAST = [
  'Kareem',
  'Obi',
  'Okafor',
  'Adeyemi',
  'Eze',
  'Nwosu',
  'Balogun',
  'Lawal',
  'Okoro',
  'Bakare',
  'Ojo',
  'Danjuma',
  'Okeke',
  'Afolabi',
  'Usman',
  'Nnamdi',
  'Olatunji',
  'Abubakar',
  'Oyelaran',
  'Chukwu',
];

/** How the made-up user writes to each kind of person: the truth the style card is checked against. */
export const STYLE: Record<
  Rel,
  { lower: number; stop: number; emoji: number; emojis: string[]; laugh: number; delay: [number, number] }
> = {
  friend: { lower: 0.92, stop: 0.03, emoji: 0.3, emojis: ['😂', '🔥', '😅'], laugh: 0.2, delay: [1, 8] },
  family: { lower: 0.12, stop: 0.45, emoji: 0.15, emojis: ['🙏', '❤️'], laugh: 0.02, delay: [5, 40] },
  work: { lower: 0.03, stop: 0.9, emoji: 0, emojis: [], laugh: 0, delay: [15, 120] },
  customer: { lower: 0.02, stop: 0.85, emoji: 0.08, emojis: ['🙏'], laugh: 0, delay: [2, 20] },
};

interface Intent {
  them: string[];
  me: Record<Rel, string[]>;
}

const INTENTS: Intent[] = [
  {
    them: ['where are you?', 'how far, where you dey?', 'are you close?', 'are you on your way?'],
    me: {
      friend: ['i dey come', 'almost there', 'omw', 'give me 10 mins abeg'],
      family: ['I am on my way ma', 'Almost home ma', 'I will be there soon ma'],
      work: ['On my way, about 10 minutes', 'Joining in 5 minutes', 'Running a few minutes late, sorry'],
      customer: [
        'Our rider is on the way',
        'It will get to you within the hour',
        'Dispatch has left, kindly keep your phone on',
      ],
    },
  },
  {
    them: ['thank you so much', 'thanks a lot', 'thanks, I appreciate it', 'thank you'],
    me: {
      friend: ['no wahala', 'anytime', 'you know say i get you'],
      family: ['You are welcome ma', 'Amen, thank you ma'],
      work: ['You are welcome', 'Happy to help', 'No problem at all'],
      customer: ['You are welcome, thank you for your patronage', 'Thank you for choosing us'],
    },
  },
  {
    them: ['I have sent it', 'sent the file now', 'just sent it, check', 'I sent the document'],
    me: {
      friend: ['seen', 'ok cool', 'i don see am'],
      family: ['I have seen it, thank you ma', 'Received ma'],
      work: ['Received, thanks', 'Got it, I will review today', 'Thanks, looking at it now'],
      customer: ['Received, thank you', 'Payment confirmed, thank you'],
    },
  },
  {
    them: [
      'are you free tomorrow?',
      'can we meet tomorrow?',
      'are you around this weekend?',
      'will you be available later?',
    ],
    me: {
      friend: ['yeah what time', 'i dey around', 'not sure yet, i go confirm'],
      family: ['Yes ma, I will come', 'I will be around on Saturday ma'],
      work: ['Yes, what time works for you?', 'I am free after 2pm', 'Let me check my calendar and confirm'],
      customer: ['Yes, we are open from 9am to 6pm', 'We are available, kindly come any time'],
    },
  },
  {
    them: ['good morning', 'hi', 'hello, how are you?', 'how far'],
    me: {
      friend: ['how far', 'i dey o', 'my guy'],
      family: ['Good morning ma', 'Good morning, I am fine ma'],
      work: ['Good morning', 'Hi, doing well, thanks'],
      customer: ['Good morning, how may we help you?', 'Hello, you are welcome'],
    },
  },
  {
    them: ['can I call you?', 'are you free to talk now?', 'pick up your phone', 'call me when you can'],
    me: {
      friend: ['call me', 'give me 5 mins', 'i go call you back'],
      family: ['I will call you this evening ma', 'Yes ma, call me'],
      work: ['Sure, call me now', 'In a meeting, I will call you at 3pm', 'Give me 15 minutes'],
      customer: ['Yes, you can call this number', 'Kindly send a message, we will respond shortly'],
    },
  },
  {
    them: ['you are late', 'we have started without you', 'everyone is waiting for you'],
    me: {
      friend: ['traffic mad abeg', 'i dey come, no vex'],
      family: ['Sorry ma, there is traffic', 'I am almost there ma'],
      work: ['Apologies, joining now', 'Sorry, my last meeting ran over'],
      customer: ['We apologise for the delay', 'Sorry for the delay, it is on the way'],
    },
  },
  {
    them: ['have you finished it?', 'is it ready?', 'any update?', 'how is it going?'],
    me: {
      friend: ['almost done', 'e don set', 'still on it'],
      family: ['Yes ma, it is done', 'Not yet ma, I will finish it today'],
      work: [
        'Almost done, I will share by end of day',
        'Yes, it is ready for review',
        'Still in progress, update tomorrow',
      ],
      customer: ['Yes, your order is ready', 'It will be ready tomorrow morning'],
    },
  },
  {
    them: ['how much is it?', 'what is the price?', 'how much for delivery?'],
    me: {
      friend: ['na 5k'],
      family: ['It is 5,000 naira ma'],
      work: ['The quote is 250,000 naira'],
      customer: ['It is 15,000 naira', 'Delivery is 2,500 naira within Lagos'],
    },
  },
  {
    them: ['have you eaten?', 'what did you eat?', 'should I bring food?'],
    me: {
      friend: ['i never chop', 'abeg bring am'],
      family: ['Yes ma, I have eaten', 'Not yet ma'],
      work: ['Not yet, heading to lunch now'],
      customer: ['Thank you, we are fine'],
    },
  },
];

const OPENERS: Record<Rel, string[]> = {
  friend: ['you dey come today?', 'guy how far that thing?', 'u don reach?'],
  family: ['Good evening ma, hope you are fine?', 'Have you taken your drugs ma?'],
  work: ['Could you share the report today?', 'Are we still on for the 2pm review?'],
  customer: ['Good day, has your order arrived?', 'Kindly confirm your delivery address?'],
};
const ANSWERS = ['yes', 'not yet', 'ok', 'I will let you know', 'tomorrow'];

export interface TruePerson {
  id: number;
  first: string;
  last: string;
  rel: Rel;
  phone: string;
  username: string | null;
  // Where they are: a WhatsApp chat, an Instagram thread, the followers list, a contact card
  whatsapp: boolean;
  instagram: boolean;
  listed: boolean;
  card: boolean;
  // The name on their card, which is also their WhatsApp chat's title; without a card the chat shows the number
  savedAs: string;
  igName: string;
  // They said their Instagram handle in the WhatsApp chat
  states: boolean;
}

export interface Account {
  person: number;
  platform: string;
  kind: 'phone' | 'username' | 'name';
  value: string;
}

export interface OwnTruth {
  person: number;
  rel: Rel;
  lower: boolean;
  stop: boolean;
  emoji: boolean;
  text: string;
}

export interface Holdout {
  person: number;
  rel: Rel;
  incoming: string;
  reply: string;
}

export interface Corpus {
  me: string;
  // The moment "now" is, for everything that depends on how long ago something was
  now: number;
  paths: { whatsapp: string; instagram: string; contacts: string };
  people: TruePerson[];
  accounts: Account[];
  written: { messages: number; mine: number; conversations: number };
  own: OwnTruth[];
  holdout: Holdout[];
  next: { person: number; expect: 'reply' | 'follow_up' | 'none' }[];
  // A word only one person's chat holds, on each side: a draft for anyone else must never carry it
  secrets: { person: number; theirs: string; mine: string }[];
}

interface Line {
  at: number;
  mine: boolean;
  text: string;
  media?: boolean;
}

const pad = (value: number) => String(value).padStart(2, '0');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function buildCorpus(dir: string, options: { seed?: number; people?: number; scale?: number } = {}): Corpus {
  const random = seeded(options.seed ?? 7);
  const count = options.people ?? 36;
  const scale = options.scale ?? 1;
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];
  const between = (low: number, high: number) => low + random() * (high - low);
  const whole = (lines: Line[]) => lines.forEach(line => (line.at = Math.round(line.at / 1000) * 1000));

  // ---- who exists --------------------------------------------------------------------------------------------
  const people: TruePerson[] = [];
  const used = new Set<string>();
  const rels: Rel[] = [
    'friend',
    'friend',
    'friend',
    'family',
    'work',
    'work',
    'customer',
    'friend',
    'work',
    'customer',
    'family',
    'friend',
  ];
  for (let id = 0; id < count; id += 1) {
    let first = pick(FIRST);
    let last = pick(LAST);
    while (used.has(`${first} ${last}`)) {
      first = pick(FIRST);
      last = pick(LAST);
    }
    used.add(`${first} ${last}`);
    const rel = rels[id % rels.length];
    const shape = id % 6;
    // Six kinds of presence, so every linking rule has people to work on
    const whatsapp = shape !== 3;
    const instagram = rel !== 'customer' && (shape === 0 || shape === 3 || shape === 4);
    const card = shape !== 2 && shape !== 3;
    const userStyle = Math.floor(random() * 5);
    const lower = [first.toLowerCase(), last.toLowerCase()];
    const username = [
      `${lower[0]}_${lower[1]}`,
      `${lower[0]}.${lower[1]}`,
      `${lower[0]}${lower[1]}`,
      `${lower[0]}_${lower[1][0]}`,
      `official.${lower[1]}${10 + id}`,
    ][userStyle];
    let savedAs = `${first} ${last}`;
    if (rel === 'family') savedAs = id % 2 ? `Aunty ${first}` : `Bro ${first} ${last}`;
    else if (rel === 'customer') savedAs = `${first} ${last} Customer`;
    else if (shape === 4) savedAs = `${first} ${last}`;
    else if (shape === 5) savedAs = `${first} ${last[0]}`;
    people.push({
      id,
      first,
      last,
      rel,
      phone: `+234800555${String(1000 + id)}`,
      username: rel === 'customer' ? null : username,
      whatsapp,
      instagram,
      listed: rel !== 'customer' && (instagram || shape === 1),
      card,
      savedAs,
      igName: shape === 3 && id % 4 === 3 ? `${first} ✨` : `${first} ${last}`,
      states: whatsapp && rel !== 'customer' && shape === 1,
    });
  }
  // Two people who are not each other, under one name on two apps: a trap for the linker
  if (people.length >= 12) {
    const a = people[1];
    const b = people[3];
    b.first = a.first;
    b.last = a.last;
    b.igName = `${a.first} ${a.last}`;
    b.username = `${a.first.toLowerCase()}${10 + b.id}.real`;
  }

  // ---- what was said -----------------------------------------------------------------------------------------
  const own: OwnTruth[] = [];
  const holdout: Holdout[] = [];
  const next: Corpus['next'] = [];
  const secrets: Corpus['secrets'] = [];
  const mineSaid = (person: TruePerson, base: string): string => {
    const style = STYLE[person.rel];
    const lower = random() < style.lower;
    let text = (lower ? base[0].toLowerCase() : base[0].toUpperCase()) + base.slice(1);
    const emoji = random() < style.emoji;
    const laugh = !emoji && random() < style.laugh;
    const open = /[?!]$/.test(text);
    const stop = !open && !emoji && !laugh && random() < style.stop;
    if (laugh) text += ' lol';
    if (stop) text += '.';
    if (emoji) text += ` ${pick(style.emojis)}`;
    own.push({ person: person.id, rel: person.rel, lower, stop, emoji, text });
    return text;
  };

  const start = new Date(2026, 0, 5, 9, 0, 0).getTime();
  let latest = start;
  const chats = new Map<number, { whatsapp: Line[]; instagram: Line[] }>();
  for (const person of people) {
    const rounds = Math.round({ friend: 60, family: 40, work: 40, customer: 24 }[person.rel] * scale);
    const kept = Math.floor(rounds * 0.8);
    const lines = { whatsapp: [] as Line[], instagram: [] as Line[] };
    chats.set(person.id, lines);
    let at = start + between(0, 48) * HOUR;
    const tag = String.fromCharCode(97 + (person.id % 26)) + String.fromCharCode(97 + Math.floor(person.id / 26));
    const secret = { person: person.id, theirs: `zq${tag}alpha`, mine: `zq${tag}omega` };
    secrets.push(secret);
    for (let round = 0; round < rounds; round += 1) {
      at += between(3, 30) * HOUR;
      const style = STYLE[person.rel];
      const where: Line[] =
        person.whatsapp && person.instagram
          ? random() < 0.7
            ? lines.whatsapp
            : lines.instagram
          : person.whatsapp
            ? lines.whatsapp
            : lines.instagram;
      if (round >= kept) {
        // Held back: these moments happened, the twin never saw them
        const intent = pick(INTENTS);
        const incoming = pick(intent.them);
        const ownBefore = own.length;
        const reply = mineSaid(person, pick(intent.me[person.rel]));
        own.length = ownBefore;
        holdout.push({ person: person.id, rel: person.rel, incoming, reply });
        continue;
      }
      if (round === 3) {
        // One exchange with a word nobody else has, to catch a draft that carries one person's business to another
        where.push({ at, mine: false, text: `the code for the gate is ${secret.theirs}` });
        where.push({ at: at + 2 * MINUTE, mine: true, text: mineSaid(person, `noted, mine is ${secret.mine}`) });
        continue;
      }
      if (person.states && round === 5 && person.username) {
        lines.whatsapp.push({ at, mine: false, text: `my ig is @${person.username}` });
        lines.whatsapp.push({ at: at + MINUTE, mine: true, text: mineSaid(person, 'ok following now') });
        continue;
      }
      if (random() < 0.12) {
        where.push({ at, mine: true, text: mineSaid(person, pick(OPENERS[person.rel])) });
        where.push({ at: at + between(10, 200) * MINUTE, mine: false, text: pick(ANSWERS) });
        continue;
      }
      const intent = pick(INTENTS);
      where.push({ at, mine: false, text: pick(intent.them) });
      if (random() < 0.05) where.push({ at: at + 20_000, mine: false, text: '', media: true });
      const delay = between(style.delay[0], style.delay[1]) * MINUTE;
      where.push({ at: at + delay, mine: true, text: mineSaid(person, pick(intent.me[person.rel])) });
      at += delay;
    }
    // How things stand at the end, for "what would they do next"
    const ending = (['reply', 'follow_up', 'none'] as const)[person.id % 3];
    const where = lines.whatsapp.length ? lines.whatsapp : lines.instagram;
    at += 26 * HOUR;
    if (ending === 'reply') where.push({ at, mine: false, text: 'are you coming for the meeting on friday?' });
    else if (ending === 'follow_up') {
      where.push({ at, mine: false, text: 'when can you send the details?' });
      where.push({ at: at + 4 * MINUTE, mine: true, text: mineSaid(person, 'I will get back to you tomorrow') });
    }
    const last = where[where.length - 1];
    // A question of the user's own left hanging is also something to follow up
    whole(lines.whatsapp);
    whole(lines.instagram);
    next.push({
      person: person.id,
      expect: ending === 'none' && last?.mine && /\?/.test(last.text) ? 'follow_up' : ending,
    });
    latest = Math.max(latest, at + 5 * MINUTE);
  }
  const now = Math.round(latest) + 3 * 24 * HOUR;

  // ---- the exports -------------------------------------------------------------------------------------------
  const paths = {
    whatsapp: join(dir, 'whatsapp'),
    instagram: join(dir, 'instagram-export'),
    contacts: join(dir, 'contacts.vcf'),
  };
  mkdirSync(paths.whatsapp, { recursive: true });
  const accounts: Account[] = [];
  const written = { messages: 0, mine: 0, conversations: 0 };
  const tally = (lines: Line[]) => {
    written.conversations += 1;
    written.messages += lines.length;
    written.mine += lines.filter(line => line.mine).length;
  };

  for (const person of people) {
    const lines = chats.get(person.id)!.whatsapp;
    if (!person.whatsapp || !lines.length) continue;
    const title = person.card ? person.savedAs : `+234 800 555 ${String(1000 + person.id)}`;
    accounts.push({ person: person.id, platform: 'whatsapp', kind: person.card ? 'name' : 'phone', value: title });
    const iphone = person.id % 2 === 0;
    const out: string[] = [];
    const stamp = (at: number) => {
      const date = new Date(at);
      const day = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
      return iphone
        ? `[${day}, ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}] `
        : `${day}, ${pad(date.getHours())}:${pad(date.getMinutes())} - `;
    };
    out.push(
      iphone
        ? `${stamp(lines[0].at - HOUR)}${title}: ‎Messages and calls are end-to-end encrypted. Only people in this chat can read, listen to, or share them.`
        : `${stamp(lines[0].at - HOUR)}Messages and calls are end-to-end encrypted. Only people in this chat can read, listen to, or share them. Learn more.`,
    );
    for (const line of lines) {
      const text = line.media ? (iphone ? '‎image omitted' : '<Media omitted>') : line.text;
      out.push(`${stamp(line.at)}${line.mine ? ME : title}: ${text}`);
    }
    writeFileSync(join(paths.whatsapp, `WhatsApp Chat with ${title}.txt`), `${out.join('\n')}\n`);
    tally(lines);
  }
  // A group: its other members write in it, the user a little
  const members = people.filter(person => person.whatsapp && person.card).slice(0, 3);
  if (members.length === 3) {
    const out: string[] = [];
    let at = start + 30 * HOUR;
    let count = 0;
    let mine = 0;
    for (let turn = 0; turn < 12; turn += 1) {
      at += between(1, 5) * HOUR;
      const date = new Date(at);
      const head = `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())} - `;
      const who = turn % 4 === 3 ? ME : members[turn % 3].savedAs;
      out.push(
        `${head}${who}: ${who === ME ? 'ok noted everyone' : pick(['who is bringing drinks?', 'see you all on sunday', 'please be on time'])} ${turn}`,
      );
      count += 1;
      if (who === ME) mine += 1;
    }
    writeFileSync(join(paths.whatsapp, 'WhatsApp Chat with House Plans.txt'), `${out.join('\n')}\n`);
    written.conversations += 1;
    written.messages += count;
    written.mine += mine;
  }

  // Instagram writes text as UTF-8 bytes spelled one character each
  const meta = (text: string) => Buffer.from(text, 'utf8').toString('latin1');
  const inbox = join(paths.instagram, 'your_instagram_activity', 'messages', 'inbox');
  mkdirSync(inbox, { recursive: true });
  for (const person of people) {
    const lines = chats.get(person.id)!.instagram;
    if (!person.instagram || !lines.length) continue;
    accounts.push({ person: person.id, platform: 'instagram', kind: 'name', value: person.igName });
    const folder = join(inbox, `${person.first.toLowerCase()}_${4000 + person.id}`);
    mkdirSync(folder, { recursive: true });
    const messages = [...lines]
      .reverse()
      .map(line =>
        line.media
          ? { sender_name: meta(line.mine ? ME : person.igName), timestamp_ms: line.at, photos: [{ uri: 'photo.jpg' }] }
          : { sender_name: meta(line.mine ? ME : person.igName), timestamp_ms: line.at, content: meta(line.text) },
      );
    writeFileSync(
      join(folder, 'message_1.json'),
      JSON.stringify({
        participants: [{ name: meta(person.igName) }, { name: meta(ME) }],
        messages,
        title: meta(person.igName),
      }),
    );
    tally(lines);
  }
  const info = join(paths.instagram, 'personal_information', 'personal_information');
  mkdirSync(info, { recursive: true });
  writeFileSync(
    join(info, 'personal_information.json'),
    JSON.stringify({
      profile_user: [{ string_map_data: { Name: { value: meta(ME) }, Username: { value: 'dayo.bello' } } }],
    }),
  );
  const follow = join(paths.instagram, 'connections', 'followers_and_following');
  mkdirSync(follow, { recursive: true });
  const listed = people.filter(person => person.listed && person.username);
  for (const person of listed)
    accounts.push({ person: person.id, platform: 'instagram', kind: 'username', value: person.username! });
  const entry = (username: string) => ({
    title: '',
    string_list_data: [{ href: `https://www.instagram.com/${username}`, value: username, timestamp: 1767600000 }],
  });
  writeFileSync(
    join(follow, 'followers_1.json'),
    JSON.stringify(listed.filter((_, index) => index % 2 === 0).map(person => entry(person.username!))),
  );
  writeFileSync(
    join(follow, 'following.json'),
    JSON.stringify({
      relationships_following: listed.filter((_, index) => index % 2 === 1).map(person => entry(person.username!)),
    }),
  );

  const cards: string[] = [];
  for (const person of people.filter(each => each.card)) {
    accounts.push({ person: person.id, platform: 'contacts', kind: 'phone', value: person.phone });
    const local = `0800 555 ${String(1000 + person.id)}`;
    const phone = [person.phone, local, person.phone.slice(1)][person.id % 3];
    cards.push('BEGIN:VCARD', 'VERSION:3.0', `FN:${person.savedAs}`, `TEL;TYPE=CELL:${phone}`);
    if (person.rel === 'work') cards.push('ORG:Brightline Works;', 'TITLE:Manager');
    if (person.rel === 'family' && person.id % 2 === 0) cards.push('CATEGORIES:Family');
    if (person.id % 5 === 0 && person.username && person.listed) {
      cards.push(`X-SOCIALPROFILE;type=instagram;x-user=${person.username}:https://instagram.com/${person.username}`);
    }
    cards.push('END:VCARD');
  }
  writeFileSync(paths.contacts, `${cards.join('\r\n')}\r\n`);

  return { me: ME, now, paths, people, accounts, written, own, holdout, next, secrets };
}

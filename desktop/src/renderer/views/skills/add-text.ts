import type { DesktopSkillPreviewReply, DesktopSkillPreviewRequest, MirrorSkill } from '@protocol';
import { SKILL_PREVIEW_FILES_MAX } from '@protocol';

/**
 * "Add a skill" (the + in Skills, docs/skills.md): its words, and turning what he chose into what Ava Brain reads.
 * Plain functions, tested on their own.
 */

export type AddFrom = 'text' | 'url' | 'files';

export const FROM_WORDS: Record<AddFrom, string> = {
  text: 'Paste',
  url: 'Link',
  files: 'File or folder',
};

export const FROM_HINTS: Record<AddFrom, string> = {
  text: 'Paste a SKILL.md, or Markdown with a name at the top (---\nname: …\n---).',
  url: 'A GitHub repository, folder or SKILL.md, a gist, or a link to a raw .md or .zip file.',
  files: 'Choose a SKILL.md or .md file, a .zip, or a skill’s folder. Only Markdown is kept: code is never installed.',
};

type Preview = Extract<DesktopSkillPreviewReply, { type: 'skill' }>;
type Flag = Preview['flags'][number];
type Reason = NonNullable<Preview['similar']>['reasons'][number];

export const FLAG_WORDS: Record<Flag, string> = {
  actions: 'It tells Ava to send, post, delete or buy. Each of those still waits for your click.',
  credentials: 'It mentions passwords, keys or codes.',
  outside_urls: 'It links to other sites.',
  hidden: 'It has hidden text. Hidden characters show as ⟨U+…⟩ below.',
  override: 'It tries to change Ava’s rules. It can’t, but read it closely.',
  long: 'It is very long.',
};

export const REASON_WORDS: Record<Reason, string> = {
  same_name: 'the same name',
  same_site: 'the same site',
  similar_purpose: 'a similar purpose',
  similar_text: 'similar tips',
};

export const CONFIRM_ADD =
  'What you add becomes guidance Ava follows in your browser whenever this skill loads. Add it?';
export const CONFIRM_UPDATE =
  'The new tips go into your skill, and Ava follows them whenever it loads. The old version stays, so you can go back. Update it?';
export const CONFIRM_RESTORE = 'Go back to this version? What the skill says now is kept as a version too.';

/** Why Ava proposes an update instead of a new skill, in a line. */
export function similarLine(similar: NonNullable<Preview['similar']>): string {
  const why = similar.reasons.map(reason => REASON_WORDS[reason]);
  return `You already have “${similar.name}”${why.length ? `, with ${why.join(' and ')}` : ''}. Ava suggests adding the new tips to it instead of keeping two skills for one job.`;
}

/** Where it loads, in a line. */
export function appliesLine(skill: { urls: string[]; keywords: string[] }): string {
  if (skill.urls.length) return skill.urls.join(', ');
  if (skill.keywords.length) return `Any page, when the task says: ${skill.keywords.join(', ')}`;
  return 'When you call it by name';
}

// Characters a reader cannot see, shown as their codes so what he reads is what is added
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿\u{E0000}-\u{E007F}]/gu;
export const revealHidden = (text: string) =>
  text.replace(INVISIBLE, char => `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

/** A version's line in the list: when it was replaced, and by what. */
export function versionLine(version: MirrorSkill['versions'][number], now = Date.now()): string {
  const why = {
    edit: 'before an edit',
    update: 'before an update',
    merge: 'before new tips were added',
    restore: 'before going back',
  }[version.why];
  const when = new Date(version.at);
  const sameDay = new Date(now).toDateString() === when.toDateString();
  const at = sameDay
    ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : when.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  return `${at}, ${why}`;
}

const MARKDOWN = /\.(md|markdown|txt)$/i;
const ZIP = /\.zip$/i;
// The largest Markdown file read, as the browser reads one
const TEXT_MAX_BYTES = 1_000_000;
const ZIP_MAX_BYTES = 5_000_000;

/** A chosen file as Ava Brain reads it: its path, and its text when it is Markdown. */
export interface PickedFile {
  path: string;
  size: number;
  text: () => Promise<string>;
  bytes: () => Promise<ArrayBuffer>;
}

/** What he chose, as the preview request: Markdown with its text, a zip as base64, anything else by name only. */
export async function filesRequest(files: PickedFile[]): Promise<DesktopSkillPreviewRequest> {
  if (!files.length) throw new Error('Choose a file or a folder first.');
  if (files.length > SKILL_PREVIEW_FILES_MAX)
    throw new Error(`That is more than ${SKILL_PREVIEW_FILES_MAX} files. Choose the skill’s own folder.`);
  const zip = files.find(file => ZIP.test(file.path));
  if (zip) {
    if (files.length > 1) throw new Error('Choose one .zip on its own.');
    if (zip.size > ZIP_MAX_BYTES) throw new Error('That zip is too large to be a skill.');
    return { from: 'files', files: [{ path: zip.path }], zip: toBase64(new Uint8Array(await zip.bytes())) };
  }
  const out: { path: string; text?: string }[] = [];
  for (const file of files) {
    if (MARKDOWN.test(file.path) && file.size <= TEXT_MAX_BYTES) out.push({ path: file.path, text: await file.text() });
    else out.push({ path: file.path });
  }
  if (!out.some(file => file.text !== undefined)) throw new Error('There is no Markdown (.md) file in what you chose.');
  return { from: 'files', files: out };
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The input he typed or pasted, as the preview request, or why it cannot be read yet. */
export function inputRequest(from: 'text' | 'url', value: string, name = ''): DesktopSkillPreviewRequest {
  const text = value.trim();
  if (from === 'url') {
    if (!/^https?:\/\/\S+$/i.test(text)) throw new Error('Paste a link that starts with https://');
    return { from: 'url', url: text, name };
  }
  if (!text) throw new Error('Paste the skill’s text first.');
  return { from: 'text', text: value };
}

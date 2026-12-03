/**
 * The words the whole package shares (docs/twin/data-model.md). Everything a host sees is defined here or in the
 * part that returns it.
 */

export type Platform = string; // 'whatsapp' | 'instagram' | 'contacts' | 'ava' | …; importers may add their own
export type HandleKind = 'phone' | 'email' | 'username' | 'name';
export const GROUPS = ['family', 'friend', 'work', 'customer', 'other'] as const;
export type Group = (typeof GROUPS)[number];
export type SourceKind = string; // 'whatsapp_export' | 'whatsapp_live' | 'instagram' | 'contacts' | 'ava_people' | …

// How a handle came to be known: seen in an export, written on a contact card, stated by the person, set by the user
export type HandleHow = 'seen' | 'profile' | 'stated' | 'user';

export interface SeenHandle {
  platform: Platform;
  kind: HandleKind;
  // As written; the store normalises it
  value: string;
  display?: string;
  how?: HandleHow;
}

/** One contact card: every handle on it is the same person. */
export interface SeenContact {
  // Where the card is from: 'contacts' (the default) or the host's own people ('ava')
  platform?: Platform;
  name?: string;
  handles: SeenHandle[];
  // A company or a label on the card ("Family"), a hint for the person's group
  hints?: string[];
  // The host's own id for this person (Ava's People)
  hostId?: string;
}

export interface SeenConversation {
  platform: Platform;
  // The platform's own key for the thread; with none, the title
  key: string;
  title: string;
  group: boolean;
  // The other person, for a one-to-one chat
  with?: SeenHandle;
}

export type MessageKind = 'text' | 'media' | 'system';

export interface SeenMessage {
  platform: Platform;
  conversation: string;
  mine: boolean;
  // Who wrote it, when it was not the user
  sender?: SeenHandle;
  // Milliseconds; null when the source gave no time (a live read without stamps)
  at: number | null;
  text: string;
  kind?: MessageKind;
}

export interface Settings {
  enabled: boolean;
  // The user's own name as each app shows it in exports
  myNames: string[];
  // For phone numbers written without a country code, e.g. '234'
  dialCode: string | null;
  autoImport: boolean;
  // A cloud model may write drafts (still only for people whose sources allow it)
  cloudDrafts: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: false,
  myNames: [],
  dialCode: null,
  autoImport: false,
  cloudDrafts: false,
};

/** The host's model, if it has one. The twin never reaches a model by itself. */
export interface TextGenerator {
  // On this computer (Ollama, LM Studio, a fine-tune): nothing leaves it
  local: boolean;
  write(prompt: { system: string; user: string }, signal?: AbortSignal): Promise<string>;
}

export class TwinError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'unreadable' | 'needs_name' | 'off',
    message: string,
  ) {
    super(message);
    this.name = 'TwinError';
  }
}

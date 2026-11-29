/** What any engine needs to speak a line of text. */
export interface SpeakOptions {
  voice?: string;
  rate?: number;
  // The request was paused, stopped or replaced while the engine was still getting ready: it must say nothing
  cancelled?: () => boolean;
}

/** Reading sentences aloud: where to report how far it got. */
export interface ReadOptions extends SpeakOptions {
  // The sentence now being heard
  onSentence?: (index: number) => void;
}

/** The one shape every engine offers, so the rest of the background never picks between them by hand. */
export interface TtsEngine {
  /** Reads from sentence `from` to the end; resolves once heard, or stopped. */
  read(sentences: string[], from: number, options?: ReadOptions): Promise<void>;
  stop(): Promise<void>;
  speaking(): Promise<boolean>;
}

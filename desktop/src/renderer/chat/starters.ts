import { BookOpen, Inbox, ListChecks, NotebookPen } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * What an empty chat offers to start with, in his own words. A click puts the words in the message box for him to
 * finish or send: nothing is sent by the click. Each is something Ava can do with her own tools on this Mac.
 */
export const STARTERS: { icon: LucideIcon; title: string; words: string }[] = [
  { icon: Inbox, title: 'What’s waiting for me?', words: 'What’s waiting for me today?' },
  { icon: ListChecks, title: 'Plan my day', words: 'Look at my tasks and help me plan my day.' },
  { icon: BookOpen, title: 'Find something I saved', words: 'Find what I saved about ' },
  { icon: NotebookPen, title: 'Remember something', words: 'Remember that ' },
];

/** A greeting for the hour, so the empty chat feels like someone is there. */
export function greeting(hour: number): string {
  if (hour < 5) return 'Up late?';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

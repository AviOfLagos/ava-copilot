import type { InteractionView } from '@protocol';

/**
 * The words of the alert for a request that waits for his click in a chat: what kind of answer Ava needs and which
 * buttons he will find, so he knows what to do before he opens it. Fixed words only: a notification shows on a locked
 * screen and the line may be read aloud, and a card can name a person or a number. Pure.
 */
export interface RequestWords {
  title: string;
  body: string;
  say: string;
}

const WHERE = 'Click the alert on your screen to open the chat.';

export function requestNotice(request: Pick<InteractionView, 'kind' | 'origin' | 'approval'>): RequestWords {
  const who = request.origin.kind === 'helper' ? 'One of Ava’s helpers' : 'Ava';
  if (request.kind === 'question') {
    return {
      title: `${who} has a question for you`,
      body: 'Open the chat to pick an answer.',
      say: `${who} has a question for you. ${WHERE}`,
    };
  }
  if (request.kind === 'handover') {
    return {
      title: `${who} needs you to take over a step`,
      body: 'Open the chat to see what to do, then give it back.',
      say: `${who} needs you to take over a step. ${WHERE}`,
    };
  }
  const choices = request.approval?.canAlways ? 'Allow once, allow every time, or decline' : 'Allow or decline';
  return {
    title: `${who} needs your OK`,
    body: `${who} asks before doing something. Open the chat: ${choices}.`,
    say: `${who} needs your OK before doing something. ${WHERE} You can ${choices.toLowerCase()}.`,
  };
}

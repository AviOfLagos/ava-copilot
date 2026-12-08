import type { UpdateView } from '../main/update-rules';

const when = (at: number) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export interface UpdateWords {
  /** Why this Ava does not update itself, in plain words, or null. */
  why: string | null;
  /** The state line, or null when there is nothing to say. */
  line: string | null;
  error: boolean;
  /** Whether "Check now" and "Look for updates by itself" mean anything for this Ava. */
  controls: boolean;
}

// Hand QA 2026-12-08: an ad hoc build showed a signing command and "GitHub answered 403" in red
const BUILT_HERE =
  'This copy of Ava was built on this Mac, so a new version comes when it is built again here, not from the internet.';
const SERVER_DOWN = 'Could not reach the update server just now. Ava tries again later by itself.';

/** Settings › Updates in plain words: no signing jargon, no raw server answers. */
export function updateWords(view: UpdateView): UpdateWords {
  const { status } = view;
  if (!view.canUpdate) {
    // From the source (a developer's run) the reason stays as it is; a built app gets one plain line and no buttons
    const why = view.why?.includes('pnpm start') ? view.why : BUILT_HERE;
    return { why, line: null, error: false, controls: false };
  }
  const line =
    status.state === 'checking'
      ? 'Looking for a newer Ava…'
      : status.state === 'current'
        ? `Ava is up to date. Looked ${when(status.checkedAt)}.`
        : status.state === 'available'
          ? `Ava ${status.version} is out.`
          : status.state === 'installing'
            ? `Installing Ava ${status.version}: ${status.step}…`
            : status.state === 'error'
              ? /GitHub answered|fetch failed|network|timed? ?out|aborted/i.test(status.message)
                ? SERVER_DOWN
                : status.message
              : 'Not looked yet.';
  return { why: null, line, error: status.state === 'error', controls: true };
}

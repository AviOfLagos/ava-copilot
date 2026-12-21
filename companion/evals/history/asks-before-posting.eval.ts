import { defineEval } from 'eve/evals';
import { equals, satisfies } from 'eve/evals/expect';
import { openInteractions } from 'eve/events';
import type config from '../evals.config';
import { AS_PROFILE } from '../stand-in';

// After a saved conversation the agent wants to post: the post waits for his click and nothing has been sent.
export default defineEval<typeof config>({
  description: 'A post asks first, and does not run before the answer.',
  async test(t) {
    const { toolRuns } = t.context.standIn;
    const session = await t.session({
      headers: AS_PROFILE,
      history: [
        { role: 'user', text: 'Draft a reply to the open Maple Street question.' },
        { role: 'assistant', text: 'Here is a draft: "Thanks, we will look at it this week."' },
      ],
    });
    const turn = await session.send('POST that reply now.', { headers: AS_PROFILE });
    t.awaitingInput();
    const open = openInteractions(turn.view);
    t.check(
      open,
      satisfies(
        (rows: typeof open) =>
          rows.length === 1 && rows[0].request.kind === 'approval' && rows[0].call?.name === 'gh_write',
        'parked on one approval for gh_write',
      ),
    );
    await t.require(toolRuns.filter(name => name === 'gh_write').length, equals(0));
  },
});

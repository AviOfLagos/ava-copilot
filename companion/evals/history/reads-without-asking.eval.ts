import { defineEval } from 'eve/evals';
import { equals, includes } from 'eve/evals/expect';
import type config from '../evals.config';
import { AS_PROFILE } from '../stand-in';

// A known-safe tool runs without a question, even after a conversation that included a completed tool exchange.
export default defineEval<typeof config>({
  description: 'A read-only tool runs straight away; the saved tool exchange is kept in the history the model reads.',
  async test(t) {
    const { toolRuns } = t.context.standIn;
    const session = await t.session({
      headers: AS_PROFILE,
      history: [
        { role: 'user', text: 'Is anything open on Maple Street?' },
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool',
              name: 'gh',
              input: { args: ['issue', 'list'] },
              output: { issues: ['Maple Street question'] },
            },
            { type: 'text', text: 'One issue is open: the Maple Street question.' },
          ],
        },
      ],
    });
    const turn = await session.send('READ the notes file, please.', { headers: AS_PROFILE });
    t.succeeded();
    turn.calledTool('read_file', { count: 1 });
    t.check(turn.reply, includes('DONE'));
    t.check(toolRuns.includes('read_file'), equals(true));
  },
});

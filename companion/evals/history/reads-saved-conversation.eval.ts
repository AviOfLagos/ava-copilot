import { defineEval } from 'eve/evals';
import { equals, includes } from 'eve/evals/expect';
import type config from '../evals.config';
import { AS_PROFILE, PROFILE_MARK } from '../stand-in';

// The next answer starts from a saved conversation: the model reads the earlier turns, and only one model call is made.
export default defineEval<typeof config>({
  description:
    'A saved conversation reaches the model as it was, with the profile instructions, at the cost of one call.',
  async test(t) {
    const { modelCalls } = t.context.standIn;
    const session = await t.session({
      headers: AS_PROFILE,
      history: [
        { role: 'user', text: 'Please keep the Maple Street launch list short.' },
        { role: 'assistant', text: 'Understood: three items at most.' },
      ],
    });
    const turn = await session.send('Which list were we keeping short?', { headers: AS_PROFILE });
    t.succeeded();
    t.check(turn.reply, includes('SEEN 3'));
    // Evals run side by side and share the stand-in, so pick out this conversation's calls by its own words
    const calls = modelCalls.filter(call => call.messages.some(m => m.text.includes('Maple Street launch list')));
    t.check(calls.length, equals(1));
    const read = calls[0];
    t.check(read?.messages.map(m => m.text).join('\n'), includes('Maple Street launch list'));
    t.check(read?.system, includes(PROFILE_MARK));
    t.usedNoTools();
  },
});

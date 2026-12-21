import { defineEvalConfig } from 'eve/evals';
import { startStandIn } from './stand-in';

/**
 * Offline evals for Ava Brain's agent (#328). `setup` starts a stand-in for Ava Brain's internal API and for the
 * model, and gives the agent process the per-run secret the same way Ava Brain does, so the real agent runs
 * (its instructions, tools and approval rule) with a scripted model and no network.
 */
export default defineEvalConfig({
  async setup() {
    const standIn = await startStandIn();
    process.env.AVI_BRAIN_INTERNAL_URL = standIn.url;
    process.env.AVI_BRAIN_INTERNAL_SECRET = standIn.secret;
    process.env.AVI_BRAIN_EVE_SECRET = standIn.secret;
    process.env.AVI_BRAIN_EVALS = '1';
    return { standIn };
  },
  async teardown(context) {
    await context?.standIn.close();
  },
  // The agent's channel wants Ava Brain's secret as a bearer token
  targetAuth: () => ({ bearer: () => process.env.AVI_BRAIN_EVE_SECRET ?? '' }),
});

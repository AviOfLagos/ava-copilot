import { defineDynamic, defineInstructions } from 'eve/instructions';
import { sessionProfile } from '../lib/avi-brain';

// The profile's own instructions, read once per session
export default defineDynamic(async ctx => {
  const profile = await sessionProfile(ctx);
  return profile.instructions.trim()
    ? defineInstructions({ content: `# Profile: ${profile.name}\n${profile.instructions}` })
    : null;
});

import { DESKTOP_SKILLS_ROUTES, desktopSkillPreviewRequestSchema } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { SkillsService } from './service';

/**
 * "Add a skill" in the app (docs/skills.md): the window sends what he pasted, linked or chose, and gets back the skill
 * as it reads, what to look at twice, and his similar skill with the update's diff. Nothing is saved here: his Save
 * goes through the skills change route, with his second click.
 */
export function skillsRoutes(deps: { service: SkillsService }): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_SKILLS_ROUTES.preview,
      name: 'desktop.skills.preview',
      auth: 'desktop',
      rate: 'desktop',
      // A zip he chose, as base64, fits
      maxBodyBytes: 8_000_000,
      async handler({ body, signal }) {
        const parsed = desktopSkillPreviewRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json(await deps.service.preview(parsed.data, signal));
      },
    },
  ];
}

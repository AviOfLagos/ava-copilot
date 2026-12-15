import { generalCount } from '../views/workspace/place-text';
import { DESKTOP_WORKSPACES_ROUTES, desktopWorkspacesReplySchema } from '@protocol';
import { useView } from '../views/ui';
import { railWorkspaces } from './nav';
import type { RailWorkspace } from './nav';

/**
 * The workspaces for the rail and the tree, read once for both: the browser's picture in Ava Brain
 * (companion/src/workspaces). `toPlace` is what sits in no workspace plus Ava's guesses waiting for his yes.
 */
export function useRailWorkspaces(chosen: string | null): {
  items: RailWorkspace[];
  current: RailWorkspace | null;
  toPlace: number;
} {
  const { loaded } = useView(DESKTOP_WORKSPACES_ROUTES.read, desktopWorkspacesReplySchema, { everyMs: 15_000 });
  const mirror = loaded.state === 'ok' ? loaded.data.mirror : null;
  return {
    ...railWorkspaces(mirror?.workspaces ?? [], chosen),
    toPlace: mirror ? generalCount(mirror) : 0,
  };
}

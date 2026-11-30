import { join } from 'node:path';

/**
 * "Get Ava ready" (docs/desktop-app.md §7.11): the folders Ava makes for him on first open, so none needs choosing,
 * and the record of whether he has seen the screen. Plain code, no Electron, so it is tested on its own.
 */

export type FolderId = 'data' | 'files' | 'recordings' | 'logs';

export interface AvaFolder {
  id: FolderId;
  label: string;
  path: string;
  // Only this user can read it
  private: boolean;
}

export interface ReadyView {
  // He has not finished or closed the screen yet: the window opens on it
  firstRun: boolean;
  folders: (AvaFolder & { made: boolean })[];
  // macOS's answer for the microphone: not-determined, granted, denied, restricted, unknown
  microphone: string;
}

export const READY_FILE = 'ready.json';

/** Ava's folders. Ava Brain's data folder follows AVI_BRAIN_HOME, as Ava Brain does (companion/src/config.ts). */
export function avaFolders(home: string, env: NodeJS.ProcessEnv = {}): AvaFolder[] {
  return [
    {
      id: 'data',
      label: 'Ava’s data',
      path: env.AVI_BRAIN_HOME ?? join(home, 'Library', 'Application Support', 'Avi Brain'),
      private: true,
    },
    { id: 'files', label: 'Ava’s files', path: join(home, 'Documents', 'Ava'), private: false },
    { id: 'recordings', label: 'Recordings', path: join(home, 'Movies', 'Ava recordings'), private: false },
    { id: 'logs', label: 'Logs', path: join(home, 'Library', 'Logs', 'Avi Brain'), private: true },
  ];
}

/** Makes each folder that is missing; a folder that cannot be made is left out, and says so as not made. */
export async function makeFolders(
  folders: AvaFolder[],
  mkdir: (path: string, mode: number) => Promise<void>,
  exists: (path: string) => Promise<boolean>,
): Promise<(AvaFolder & { made: boolean })[]> {
  const out: (AvaFolder & { made: boolean })[] = [];
  for (const folder of folders) {
    try {
      await mkdir(folder.path, folder.private ? 0o700 : 0o755);
    } catch {
      // Not allowed (he said no to Documents) or not possible: shown as not made
    }
    out.push({ ...folder, made: await exists(folder.path) });
  }
  return out;
}

/** Whether the record says he is past the screen. A record that does not read counts as not seen. */
export function seenReady(text: string | null): boolean {
  if (!text) return false;
  try {
    return (JSON.parse(text) as { seen?: unknown }).seen === true;
  } catch {
    return false;
  }
}

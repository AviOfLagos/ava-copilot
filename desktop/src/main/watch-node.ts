import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { appLog } from './applog';
import { RUNNING_MARK, runWatch } from './watch';

/**
 * The watcher's own program (dist/watch.cjs): run by Ava's binary as plain Node (ELECTRON_RUN_AS_NODE), from the job
 * macOS keeps running. No app starts, so macOS never takes it for Ava, and `open` starts the real one.
 */
const program = process.execPath;
runWatch({
  program,
  // …/Ava.app/Contents/MacOS/Ava → …/Ava.app
  bundle: resolve(program, '..', '..', '..'),
  // Where the app keeps its data (Electron's userData for an app named Ava)
  mark: join(homedir(), 'Library', 'Application Support', 'Ava', RUNNING_MARK),
  log: appLog(join(homedir(), 'Library', 'Logs', 'Ava', 'app.log')),
});

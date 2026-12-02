import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { app } from 'electron';
import { appLog } from './applog';
import { RUNNING_MARK, runWatch, WATCH_FLAG } from './watch';

/**
 * Ava's program starts as one of two things: the app, or (with --ava-watch, from the job macOS keeps running) the
 * small watcher that opens Ava again if it stops without being quit. The watcher has no window, tray or Dock icon.
 */
if (process.argv.includes(WATCH_FLAG)) {
  app.setName('Ava');
  app.dock?.hide();
  void app.whenReady().then(() =>
    runWatch({
      program: process.execPath,
      // …/Ava.app/Contents/MacOS/Ava → …/Ava.app
      bundle: resolve(process.execPath, '..', '..', '..'),
      mark: join(app.getPath('userData'), RUNNING_MARK),
      log: appLog(join(homedir(), 'Library', 'Logs', 'Ava', 'app.log')),
    }),
  );
} else {
  void import('./main');
}

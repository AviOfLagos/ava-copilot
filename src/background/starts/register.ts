// Each background start goes in the start log, with its reason when Chrome gives one (#41, ./log.ts)
import { createLogger } from '../log';
import { StartLog } from './log';

const logger = createLogger('Starts');

const area = globalThis.chrome?.storage?.session;

export const startLog = new StartLog({
  get: async key => (area ? await area.get(key) : {}),
  set: async items => {
    if (area) await area.set(items);
  },
});

void startLog.started(Date.now()).catch(error => logger.warning('The start log was not written', error));

chrome.runtime.onStartup.addListener(() => void startLog.because('browser_start').catch(() => {}));
chrome.runtime.onInstalled.addListener(details => {
  const reason = details.reason === 'install' ? 'install' : details.reason === 'update' ? 'update' : 'browser_update';
  void startLog.because(reason).catch(() => {});
});

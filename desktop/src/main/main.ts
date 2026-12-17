import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LISTEN_MODEL_IDS } from '@protocol';
import type { ListenModelId } from '@protocol';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  session,
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import type { AppearanceSettingsConfig } from '@appearance';
import { IPC } from '../shared/ipc';
import type { BrainView, MacPermission, MacPermissionState, MacPermissions, ViewReply } from '../shared/ipc';
import { parseTarget } from '../shared/targets';
import type { OpenTarget } from '../shared/targets';
import { zoomFactor } from '../shared/text-size';
import type { TextSizeChange } from '../shared/text-size';
import { AppearanceStore } from './appearance-store';
import { runDesktopSettingsMigrations } from './settings-migrate';
import { BrainClient, BrainError, brainLocation, isViewPath, VIEW_BODY_MAX } from './brain';
import { BrainHost, hostLine } from './host';
import { avaFolders, makeFolders, READY_FILE, seenReady } from './ready';
import type { FolderId, ReadyView } from './ready';
import type { BrainCommand, ChildLike, HostState } from './host';
import { checkAgentClick, checkModelSet, checkText, isAgentName, isChatId, isKeysAskId } from './validate';
import { Updater } from './updater';
import { allowPermission } from './permissions';
import { appLog } from './applog';
import { Startup } from './startup';
import type { LoginItems } from './startup';
import { WatcherAgent } from './watcher-agent';
import { readMark, RUNNING_MARK, WATCHER_BEAT, writeMarkText } from './watch';
import type { MarkState } from './watch';
import { buildStamp, newBuildInstalled, restartNow, shouldRepairWatcher, watcherHealth } from './keep-running';
import { bundleOf } from './update-rules';
import { loadDurable, updateDurable } from './durable';
import {
  AWAKE_CHECK_MS,
  awakeLine,
  awakeState,
  batteryPercent,
  STAY_AWAKE_DEFAULTS,
  STAY_AWAKE_FILE,
} from './stay-awake';
import type { AwakeState } from './stay-awake';
import { MacSpeech, SPEAK_TEXT_MAX } from './say';
import { speakEngine } from './voice-engine';
import { MacListener } from './listen';
import { LiveVoice, liveStartSchema, liveToolResultSchema } from './live';
import type { LiveSocket } from './live';

/**
 * The Ava desktop app's main process (docs/desktop-app.md, D1): one window with the Ava chat, Ava Brain's health and
 * the appearance record. The window has no Node and no network of its own: it asks here, through the preload.
 */

const location = brainLocation();
// Ava's diary: when it opened, why it quit, when Ava Brain stopped (~/Library/Logs/Ava/app.log)
const log = appLog(join(homedir(), 'Library', 'Logs', 'Ava', 'app.log'));
// An Ava Brain without a route this app uses is an older build still running: the app's own one is started again
// from this Ava.app, once per run (a second restart from the same Ava.app could not help, and would cut off a chat).
// For two minutes after it, another missing route is that same restart, still under way
let olderRestartAt: number | null = null;
const brain = new BrainClient({
  location,
  onOlder: () => {
    if (olderRestartAt !== null) return Date.now() - olderRestartAt < 2 * 60_000;
    if (host?.current().kind !== 'running') return false;
    olderRestartAt = Date.now();
    log('Ava Brain older than the app: starting the matching one');
    void host?.restart();
    return true;
  },
});
const macSpeech = new MacSpeech();
// The Mac's own speech recognition (docs/desktop-voice.md, V5), through the helper the app carries
const macListener = MacListener.at(
  app.isPackaged
    ? join(process.resourcesPath, 'bin', 'ava-listen')
    : join(__dirname, '..', 'native', 'build', 'ava-listen'),
);
let tray: Tray | null = null;
let host: BrainHost | null = null;

/** Runs Ava Brain as the LaunchAgent did: the same program, arguments, folder and variables, its log appended to. */
function spawnBrain(command: BrainCommand) {
  const log = command.log ?? join(homedir(), 'Library', 'Logs', 'Avi Brain', 'brain.log');
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  const fd = openSync(log, 'a', 0o600);
  const user = userInfo();
  // The port and data folder the app looks at, when he set them, so both look at the same Ava Brain
  const where = Object.fromEntries(
    ['AVI_BRAIN_PORT', 'AVI_BRAIN_HOME'].flatMap(key => (process.env[key] ? [[key, process.env[key]!]] : [])),
  );
  try {
    const child = spawn(command.program, command.args, {
      cwd: command.cwd ?? undefined,
      // Only what launchd gave it, plus who he is: nothing else of the app's own environment
      env: {
        ...command.env,
        ...where,
        HOME: user.homedir,
        USER: user.username,
        LOGNAME: user.username,
        TMPDIR: process.env.TMPDIR ?? '/tmp',
      },
      stdio: ['ignore', fd, fd],
      // Its own process group: a stop reaches the launcher and the node it runs
      detached: true,
    });
    return {
      get pid() {
        return child.pid;
      },
      kill: (signal: NodeJS.Signals) => {
        try {
          if (child.pid) process.kill(-child.pid, signal);
          return true;
        } catch {
          return child.kill(signal);
        }
      },
      on: (event: 'exit' | 'error', listener: (...args: unknown[]) => void) => child.on(event, listener),
    } as ChildLike;
  } finally {
    // The child has its own copy
    closeSync(fd);
  }
}

let trayState: HostState | null = null;
function refreshTray(state: HostState): void {
  trayState = state;
  if (!tray) return;
  const record = host;
  tray.setTitle(
    state.kind === 'running' || state.kind === 'elsewhere' || state.kind === 'launchagent' ? 'Ava' : 'Ava ·',
  );
  tray.setToolTip(hostLine(state));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: hostLine(state), enabled: false },
      ...(state.kind === 'failed' || state.kind === 'missing' ? [{ label: state.message, enabled: false }] : []),
      ...(newBuild ? [{ label: 'Restart to update', click: () => restartAva('new build') }] : []),
      // Said while it holds (#434), so a Mac that does not sleep is never a mystery
      ...(awake.hold ? [{ label: 'Keeping your Mac awake while Ava works', enabled: false }] : []),
      { type: 'separator' },
      { label: 'Open Ava', click: () => (window ? window.show() : createWindow()) },
      ...(state.kind === 'launchagent'
        ? [{ label: 'Run Ava Brain in the app', click: () => void record?.takeBack() }]
        : state.kind === 'missing'
          ? []
          : [
              { label: 'Restart Ava Brain', click: () => void record?.restart() },
              { label: 'Give Ava Brain back to the LaunchAgent', click: () => void record?.giveBack() },
            ]),
      { type: 'separator' },
      { label: 'Restart Ava', click: () => restartAva('menu') },
      { label: 'Turn Ava off…', click: () => void turnOff() },
    ]),
  );
}

/**
 * Ava Brain inside Ava.app (docs/desktop-app.md §7.11, made by scripts/package-mac.mjs): run with Ava's own binary as
 * Node, so nothing else is needed on the Mac. null when run from source: the LaunchAgent's command is used then.
 */
function bundledBrain(): BrainCommand | null {
  if (!app.isPackaged) return null;
  const dir = join(process.resourcesPath, 'brain');
  const script = join(dir, 'dist', 'nex-brain.mjs');
  if (!existsSync(script)) return null;
  return {
    program: process.execPath,
    args: [script, 'start'],
    cwd: dir,
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      // Every eve command reports usage to Vercel unless told not to
      EVE_TELEMETRY_DISABLED: '1',
      AVI_BRAIN_PACKAGE_DIR: dir,
      // As the LaunchAgent had it: Docker and the CLIs Ava Brain may run
      PATH: '/opt/homebrew/bin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin',
    },
    log: null,
  };
}

function startHost(): void {
  host = new BrainHost({
    bundled: bundledBrain(),
    home: homedir(),
    uid: process.getuid?.() ?? 501,
    appData: app.getPath('userData'),
    exec: (command, args) =>
      new Promise(resolve =>
        execFile(command, args, { timeout: 15_000 }, (error, stdout) =>
          resolve({ code: error ? Number((error as { code?: number }).code ?? 1) || 1 : 0, stdout: String(stdout) }),
        ),
      ),
    spawn: spawnBrain,
    readFile: path => readFile(path, 'utf8').catch(() => null),
    writeFile: (path, text) => writeFile(path, text, { mode: 0o600 }),
    rename,
    answers: async () => {
      try {
        await fetch(`${location.base}/v1/health`, { method: 'POST', signal: AbortSignal.timeout(2000) });
        return true;
      } catch {
        return false;
      }
    },
    // His choice in Settings › Startup decides; giving Ava Brain back to the LaunchAgent turns opening at login off
    loginItem: open => {
      // The host runs Ava Brain: his switch decides. He gave it back to the LaunchAgent: Ava does not need to
      // open at login, and his switch says so
      void (open ? startup.apply() : startup.set(false)).then(view =>
        log('startup', { on: view.on, login: view.login, watcher: view.watcher }),
      );
    },
    onState: state => {
      if (state.kind === 'restarting' || state.kind === 'failed') {
        log(`Ava Brain ${state.kind}`, state.kind === 'failed' ? { message: state.message } : { inMs: state.inMs });
      }
      refreshTray(state);
    },
  });
  tray = new Tray(nativeImage.createEmpty());
  refreshTray(host.current());
  void host.start().catch(error => refreshTray({ kind: 'failed', message: (error as Error).message.slice(0, 200) }));
}
let appearance: AppearanceStore;
let startup: Startup;
let updater: Updater;
let window: BrowserWindow | null = null;

async function brainView(): Promise<BrainView> {
  try {
    const status = await brain.status();
    return {
      state: 'on',
      version: status.version,
      browserOpen: status.browserOpen,
      whatsapp: status.whatsapp,
      queued: status.queued,
      assistantReady: status.assistant?.ready ?? false,
    };
  } catch (error) {
    return { state: 'off', message: error instanceof BrainError ? error.message : 'Ava Brain did not answer.' };
  }
}

async function outcome(run: () => Promise<unknown>): Promise<{ ok: boolean; message?: string }> {
  try {
    await run();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Ava Brain did not take it.' };
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.brainStatus, () => brainView());
  ipcMain.handle(IPC.send, async (_event, chatId: unknown, text: unknown) => {
    if (!isChatId(chatId)) return { ok: false, message: 'Not a conversation of this app.' };
    const words = checkText(text);
    if (!words) return { ok: false, message: 'Nothing to send.' };
    try {
      await brain.send(chatId, words);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Ava Brain did not take it.' };
    }
  });
  ipcMain.handle(IPC.replies, async (_event, after: unknown) => {
    const from = typeof after === 'number' && Number.isInteger(after) && after >= 0 ? after : 0;
    try {
      return await brain.replies(from);
    } catch {
      return { replies: [], restarted: false };
    }
  });
  ipcMain.handle(IPC.startSeq, async () => {
    try {
      return (await brain.status()).lastSeq;
    } catch {
      // Not known yet: the window asks again, rather than reading old answers again from the start
      return null;
    }
  });
  ipcMain.handle(IPC.appearance, () => appearance.get());
  ipcMain.handle(IPC.setAppearance, (_event, changes: unknown) =>
    appearance.update((changes && typeof changes === 'object' ? changes : {}) as Partial<AppearanceSettingsConfig>),
  );
  ipcMain.handle(IPC.systemDark, () => nativeTheme.shouldUseDarkColors);
  ipcMain.handle(IPC.takeZoomFold, event => {
    const factor = zoomFolds.get(event.sender.id) ?? null;
    zoomFolds.delete(event.sender.id);
    return factor;
  });
  // Ava Keys (#61): what the window sends is checked here before it reaches Ava Brain
  ipcMain.handle(IPC.keys, async () => {
    try {
      return await brain.keys();
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.keysAnswer, async (_event, id: unknown, answer: unknown) => {
    if (!isKeysAskId(id) || (answer !== 'done' && answer !== 'cant')) return { ok: false, message: 'Not a request.' };
    return outcome(() => brain.keysAnswer(id, answer));
  });
  ipcMain.handle(IPC.keysAgent, async (_event, name: unknown, off: unknown) => {
    if (!isAgentName(name) || typeof off !== 'boolean') return { ok: false, message: 'Not an agent.' };
    return outcome(() => brain.keysAgent(name, off));
  });
  // The Agents screen (#38)
  ipcMain.handle(IPC.agents, async () => {
    try {
      return await brain.agents();
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.agentCommand, async (_event, command: unknown) => {
    const click = checkAgentClick(command);
    if (!click) return { ok: false, message: 'Not a click Ava knows.' };
    try {
      const reply = await brain.agentCommand(click);
      return { ok: true, id: reply.id };
    } catch (error) {
      return { ok: false, message: error instanceof BrainError ? error.message : 'Ava Brain did not take it.' };
    }
  });
  // Ava's model (D7a): the key passes through here to Ava Brain and the Keychain, and is never kept or logged
  // Feature views (docs/desktop-port.md): one door to their own /desktop/v1/ routes, the token kept here
  ipcMain.handle(IPC.view, async (_event, path: unknown, body: unknown): Promise<ViewReply> => {
    if (!isViewPath(path)) return { ok: false, message: 'That is not a route of the Ava window.' };
    try {
      const size = body === undefined ? 0 : (JSON.stringify(body)?.length ?? 0);
      if (size > VIEW_BODY_MAX) return { ok: false, message: 'That is too much to send to Ava Brain at once.' };
      return { ok: true, data: await brain.view(path, body) };
    } catch (error) {
      return { ok: false, message: error instanceof BrainError ? error.message : 'Ava Brain did not answer.' };
    }
  });
  ipcMain.handle(IPC.model, async () => {
    try {
      return await brain.model();
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.update, () => updater.view());
  ipcMain.handle(IPC.updateCheck, () => updater.check());
  // Only his click in the window installs; nothing else calls this
  ipcMain.handle(IPC.updateInstall, () => updater.install());
  ipcMain.handle(IPC.updateAuto, (_event, on: unknown) =>
    typeof on === 'boolean' ? updater.setAuto(on) : updater.view(),
  );
  ipcMain.handle(IPC.setModel, async (_event, model: unknown, key: unknown) => {
    const request = checkModelSet(model, key);
    if (!request) return { ok: false, message: 'That model is not one Ava can use: check the address and the key.' };
    try {
      return { ok: true, status: await brain.setModel(request.model, request.key) };
    } catch (error) {
      return { ok: false, message: error instanceof BrainError ? error.message : 'Ava Brain did not take it.' };
    }
  });
  // Get Ava ready (§7.11). Making the folders is what asks macOS for Documents and Movies, while the screen is open
  const readyFile = () => join(app.getPath('userData'), READY_FILE);
  // Folders are made on first run and on Done only: one he removed later is not made again behind his back
  const readyView = async (make = false): Promise<ReadyView> => {
    const firstRun = !seenReady(await readFile(readyFile(), 'utf8').catch(() => null));
    return {
      firstRun,
      folders: await makeFolders(
        avaFolders(homedir(), process.env),
        async (path, mode) => {
          if (make || firstRun) await mkdir(path, { recursive: true, mode });
        },
        async path => (await stat(path).catch(() => null))?.isDirectory() ?? false,
      ),
      microphone: systemPreferences.getMediaAccessStatus('microphone'),
    };
  };
  ipcMain.handle(IPC.ready, () => readyView());
  ipcMain.handle(IPC.readyMicrophone, async () => {
    await systemPreferences.askForMediaAccess('microphone').catch(() => false);
    return systemPreferences.getMediaAccessStatus('microphone');
  });
  // Settings › Permissions: what macOS lets Ava use; a fix asks macOS where it still can, else opens its pane
  const macState = (value: string): MacPermissionState =>
    value === 'granted' || value === 'denied' || value === 'restricted' || value === 'not-determined'
      ? value
      : 'unknown';
  const macPermissions = (): MacPermissions => ({
    microphone: macState(systemPreferences.getMediaAccessStatus('microphone')),
    screen: macState(systemPreferences.getMediaAccessStatus('screen')),
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied',
  });
  const PRIVACY_PANES: Record<MacPermission, string> = {
    microphone: 'Privacy_Microphone',
    calendars: 'Privacy_Calendars',
    screen: 'Privacy_ScreenCapture',
    accessibility: 'Privacy_Accessibility',
  };
  ipcMain.handle(IPC.macPermissions, () => macPermissions());
  ipcMain.handle(IPC.macPermissionFix, async (_event, which: unknown) => {
    if (typeof which !== 'string' || !Object.hasOwn(PRIVACY_PANES, which)) return macPermissions();
    const asked = which === 'microphone' && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined';
    if (asked) await systemPreferences.askForMediaAccess('microphone').catch(() => false);
    else {
      const pane = PRIVACY_PANES[which as MacPermission];
      await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    }
    return macPermissions();
  });
  ipcMain.handle(IPC.readyShow, async (_event, id: unknown) => {
    const folder = avaFolders(homedir(), process.env).find(item => item.id === (id as FolderId));
    if (folder) await shell.openPath(folder.path);
  });
  ipcMain.handle(IPC.readyDone, async () => {
    const view = await readyView(true);
    await writeFile(readyFile(), JSON.stringify({ seen: true, at: Date.now() }), { mode: 0o600 });
    return { ...view, firstRun: false };
  });
  ipcMain.handle(IPC.startup, async () => startup.view(await startup.wanted()));
  ipcMain.handle(IPC.keepRunning, async () => ({ newBuild, watcher: await watcherView() }));
  ipcMain.handle(IPC.stayAwake, async () => stayAwakeView());
  ipcMain.handle(IPC.setStayAwake, async (_event, on: unknown) => {
    if (typeof on !== 'boolean') return stayAwakeView();
    log('stay awake set', { on });
    await updateDurable(stayAwakePath(), STAY_AWAKE_DEFAULTS, { on });
    awakeOn = on;
    await checkAwake();
    return stayAwakeView();
  });
  ipcMain.handle(IPC.restart, () => restartAva('window'));
  ipcMain.handle(IPC.setStartup, async (_event, on: unknown) => {
    if (typeof on !== 'boolean') return startup.view(await startup.wanted());
    log('startup set', { on });
    return startup.set(on);
  });
  ipcMain.handle(IPC.choosePaths, async (event, kind: unknown) => {
    const folder = kind === 'folder';
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: folder ? 'Add a folder to Ava’s knowledge' : 'Add files to Ava’s knowledge',
      buttonLabel: 'Add',
      properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
    };
    const chosen = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return chosen.canceled ? [] : chosen.filePaths.slice(0, 50);
  });
  ipcMain.handle(IPC.transcribe, async (_event, id: unknown, language: unknown, samples: unknown) => {
    if (!isListenModelId(id) || typeof language !== 'string' || language.length > 20) {
      return { ok: false, message: 'That recording could not be sent.' };
    }
    if (!(samples instanceof Float32Array) || samples.length > TRANSCRIBE_SAMPLES_MAX) {
      return { ok: false, message: 'That recording is longer than a minute.' };
    }
    // The Mac itself first: most accurate, fastest, nothing to download; Ava Brain's model when it cannot
    let macFailed = false;
    if (await macListener.canListen(language)) {
      try {
        return { ok: true, text: await macListener.transcribe(samples, language) };
      } catch (error) {
        macFailed = true;
        log('mac listening fell back', { why: error instanceof Error ? error.message : 'error' });
      }
    }
    try {
      const reply = await brain.transcribe(id, language, samples);
      return { ok: true, text: reply.text };
    } catch (error) {
      // Without the model in Ava Brain, a Mac that failed once is the whole story: say so, and ask him to repeat it
      if (macFailed) return { ok: false, message: 'The Mac could not write that down. Please say it again.' };
      return { ok: false, message: error instanceof BrainError ? error.message : 'Ava Brain did not write it down.' };
    }
  });
  ipcMain.handle(IPC.listenReady, async (_event, language: unknown) =>
    typeof language === 'string' && language.length <= 20 ? macListener.canListen(language) : false,
  );
  ipcMain.handle(IPC.takeOpenTarget, async event => {
    if (!window || event.sender !== window.webContents) return null;
    const target = linkTarget;
    linkTarget = null;
    return target;
  });
  // A Mac notification was clicked: its window comes forward, even from the tray
  ipcMain.handle(IPC.focusWindow, async event => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) return;
    if (owner !== window) return;
    owner.show();
    owner.focus();
  });
  ipcMain.handle(IPC.openBrowser, async () => {
    log('open browser');
    return openBrowser();
  });
  ipcMain.handle(IPC.speak, async (_event, text: unknown, voice: unknown, lang: unknown, rate: unknown) => {
    const valid =
      typeof text === 'string' &&
      text.length <= SPEAK_TEXT_MAX &&
      (voice === null || (typeof voice === 'string' && voice.length <= 100)) &&
      typeof lang === 'string' &&
      lang.length <= 20 &&
      typeof rate === 'number';
    if (!valid) return { ok: false, message: 'That could not be read aloud.' };
    const engine = speakEngine(voice);
    if (engine.engine === 'kokoro') {
      try {
        return { ok: true, audio: await brain.speak(text, engine.voice, Math.min(2, Math.max(0.5, rate))) };
      } catch (error) {
        // He stopped her before this sentence was made: nobody wants it, in any voice
        if (error instanceof BrainError && error.status === 409) return { ok: false, message: 'She was stopped.' };
        // Her natural voice could not say it (not downloaded, Ava Brain busy or off): the Mac voice says it instead
        log('natural voice fell back', { why: error instanceof BrainError ? error.message : 'error' });
      }
    }
    try {
      return {
        ok: true,
        audio: await macSpeech.render(text, engine.engine === 'mac' ? engine.voice : null, lang, rate),
      };
    } catch {
      return { ok: false, message: 'The Mac voice did not speak.' };
    }
  });
  ipcMain.handle(IPC.endOfTurn, async (_event, samples: unknown) => {
    if (!(samples instanceof Float32Array) || samples.length > TRANSCRIBE_SAMPLES_MAX) return null;
    // Not downloaded, Ava Brain off or slow: unknown, and his pause alone ends his turn
    return brain.endOfTurn(samples).catch(() => null);
  });
  // The live voice (V7): one conversation at a time, owned by the window that started it
  let liveOwner: Electron.WebContents | null = null;
  const live = new LiveVoice({
    token: model => brain.liveToken(model),
    socket: url => {
      const socket = new WebSocket(url);
      // Gemini sends its JSON in binary frames: as bytes, not Blobs, so they read at once
      socket.binaryType = 'arraybuffer';
      return socket as unknown as LiveSocket;
    },
    emit: event => {
      if (liveOwner && !liveOwner.isDestroyed()) liveOwner.send(IPC.liveEvent, event);
    },
    log,
  });
  ipcMain.handle(IPC.liveStart, async (event, options: unknown) => {
    const parsed = liveStartSchema.safeParse(options);
    if (!parsed.success) return { ok: false, message: 'That live voice setting is not valid.' };
    liveOwner = event.sender;
    event.sender.once('destroyed', () => {
      if (liveOwner === event.sender) live.stop();
    });
    try {
      await live.start(parsed.data);
      return { ok: true };
    } catch (error) {
      live.stop();
      const message =
        error instanceof BrainError || error instanceof Error ? error.message : 'The live voice did not start.';
      log('live voice did not start', { why: message.slice(0, 160) });
      return { ok: false, message };
    }
  });
  ipcMain.on(IPC.liveAudio, (event, samples: unknown) => {
    if (event.sender !== liveOwner || !(samples instanceof Float32Array) || samples.length > 16_000) return;
    live.audio(samples);
  });
  ipcMain.on(IPC.liveToolResult, (event, id: unknown, result: unknown) => {
    if (event.sender !== liveOwner || typeof id !== 'string' || id.length > 200) return;
    const parsed = liveToolResultSchema.safeParse(result);
    if (parsed.success) live.toolResult(id, parsed.data);
  });
  ipcMain.handle(IPC.liveStop, event => {
    if (event.sender === liveOwner) live.stop();
  });
  ipcMain.handle(IPC.speakStop, async () => {
    // Stamped here, before any sentence of a next answer can reach Ava Brain
    await brain.speakCancel(Date.now()).catch(() => undefined);
  });
  ipcMain.handle(IPC.openChatWindow, (_event, chatId: unknown) => openChatWindow(chatId));
  ipcMain.handle(IPC.chatWindow, (_event, chatId: unknown, action: unknown) => chatWindow(chatId, action));
  // Every window follows the Mac's light and dark
  nativeTheme.on('updated', () => {
    for (const open of BrowserWindow.getAllWindows()) {
      open.webContents.send(IPC.systemTheme, nativeTheme.shouldUseDarkColors);
    }
  });
}

// His browser, by name: Brave first (the one he uses), Chrome when Brave is not there. Only these two, never a path
const BROWSERS = ['Brave Browser', 'Google Chrome'] as const;
function openBrowser(): Promise<{ ok: boolean; message?: string }> {
  const tryOne = (index: number): Promise<{ ok: boolean; message?: string }> =>
    new Promise(resolve => {
      const name = BROWSERS[index];
      if (!name) {
        resolve({ ok: false, message: 'Neither Brave nor Chrome is installed on this Mac.' });
        return;
      }
      execFile('/usr/bin/open', ['-a', name], { timeout: 15_000 }, error =>
        error ? void tryOne(index + 1).then(resolve) : resolve({ ok: true }),
      );
    });
  return tryOne(0);
}

const TRANSCRIBE_SAMPLES_MAX = 16_000 * 60;
const isListenModelId = (id: unknown): id is ListenModelId => LISTEN_MODEL_IDS.includes(id as ListenModelId);

// Page zooms waiting to be folded into Text size, by window: taken once by that window (takeZoomFold)
const zoomFolds = new Map<number, number>();

/** ⌘=, ⌘− and ⌘0 move Ava's Text size in the window in front, instead of a page zoom nothing in Ava shows. */
function textSize(change: TextSizeChange): void {
  const target = BrowserWindow.getFocusedWindow() ?? window;
  if (target && !target.isDestroyed()) target.webContents.send(IPC.textSize, change);
}

function setAppMenu(): void {
  const larger = { label: 'Larger Text', click: () => textSize({ step: 1 }) };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { ...larger, accelerator: 'CmdOrCtrl+=' },
          // ⌘+ (shift) does the same, as in every Mac app
          { ...larger, accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true },
          { label: 'Smaller Text', accelerator: 'CmdOrCtrl+-', click: () => textSize({ step: -1 }) },
          { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => textSize({ reset: true }) },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

function createWindow(): void {
  window = makeWindow();
  window.on('closed', () => {
    window = null;
  });
}

// Chats in windows of their own (#213), by chat id: one window per chat
const chatWindows = new Map<string, BrowserWindow>();
const CHAT_ID = /^dc_[a-z0-9]{8,40}$/;

function openChatWindow(chatId: unknown): { ok: boolean } {
  if (typeof chatId !== 'string' || !CHAT_ID.test(chatId)) return { ok: false };
  const open = chatWindows.get(chatId);
  if (open && !open.isDestroyed()) {
    open.show();
    open.focus();
    return { ok: true };
  }
  const made = makeWindow({ chat: chatId });
  chatWindows.set(chatId, made);
  made.on('closed', () => {
    if (chatWindows.get(chatId) === made) chatWindows.delete(chatId);
  });
  return { ok: true };
}

/** A chat's own window, if open: to the front, or closed. The main window asks before showing that chat itself. */
function chatWindow(chatId: unknown, action: unknown): { ok: boolean } {
  if (typeof chatId !== 'string' || !CHAT_ID.test(chatId)) return { ok: false };
  const open = chatWindows.get(chatId);
  if (!open || open.isDestroyed()) return { ok: false };
  if (action === 'close') open.close();
  else {
    open.show();
    open.focus();
  }
  return { ok: true };
}

function makeWindow(query?: Record<string, string>): BrowserWindow {
  const made = new BrowserWindow({
    width: query ? 760 : 980,
    height: 760,
    minWidth: 420,
    minHeight: 480,
    title: 'Ava',
    backgroundColor: '#0c0e13',
    titleBarStyle: 'hiddenInset',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
    },
  });
  made.once('ready-to-show', () => made.show());
  // A page zoom kept from before (⌘= used to set it) goes into Text size once; the page stays at 100%
  made.webContents.on('did-finish-load', () => {
    const level = made.webContents.getZoomLevel();
    if (level === 0) return;
    zoomFolds.set(made.webContents.id, zoomFactor(level));
    made.webContents.setZoomLevel(0);
    made.webContents.send(IPC.textSize, { pending: true } satisfies TextSizeChange);
  });
  // The window never goes anywhere else, and opens nothing itself: links go to the default browser
  made.webContents.on('will-navigate', event => event.preventDefault());
  made.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void made.loadFile(join(__dirname, 'renderer', 'index.html'), query ? { query } : undefined);
  return made;
}

app.setName('Ava');
// One Ava: a second copy (a double click, or opened again by its watcher) hands over to the first and leaves
const primary = app.requestSingleInstanceLock();
if (!primary) app.exit(0);
// Set once whenReady has run the settings migrations and registered IPC: a window made before then would have no handlers
let booted = false;
app.on('second-instance', () => {
  if (!booted) return;
  if (window) window.show();
  else createWindow();
});
// ava:// opens Ava (the extension's "Open Ava" when Ava Brain does not answer). A link may name one item
// (ava://inbox/<id>, shared/targets.ts): the window opens it. Nothing else in the link is acted on
app.setAsDefaultProtocolClient('ava');
let linkTarget: OpenTarget | null = null;
function deliverTarget(): void {
  if (!linkTarget || !window || window.webContents.isLoading()) return;
  window.webContents.send(IPC.openTarget, linkTarget);
  linkTarget = null;
}
app.on('open-url', (event, url) => {
  event.preventDefault();
  // Opened by a link before it was ready: the window takes the item once it has loaded
  linkTarget = parseTarget(url);
  if (!booted) return;
  if (window) {
    window.show();
    window.focus();
  } else createWindow();
  deliverTarget();
});
app.whenReady().then(async () => {
  if (!primary) return;
  // This build's settings ledger, before anything reads his files (docs/settings.md)
  await runDesktopSettingsMigrations(app.getPath('userData'));
  appearance = new AppearanceStore(join(app.getPath('userData'), 'appearance.json'));
  setAppMenu();
  // An update quits to restart: the watcher gives the new Ava time to open
  updater = new Updater(() => {
    quitReason = 'restart';
  });
  void updater.start();
  // Only the microphone, only for Ava's own page (docs/desktop-voice.md, V2); everything else is refused
  const appPage = pathToFileURL(join(__dirname, 'renderer', 'index.html')).href;
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(allowPermission(permission, details as { requestingUrl?: string; mediaTypes?: string[] }, appPage)),
  );
  const settings = app.getLoginItemSettings();
  log('opened', { version: app.getVersion(), atLogin: settings.wasOpenedAtLogin, pid: process.pid });
  // The mark the watcher reads (watch.ts): 'running' while Ava runs, and on the way out why it went. Only the
  // installed Ava writes it: one run from source must not make the watcher open /Applications/Ava.app
  if (app.isPackaged) {
    mark = join(app.getPath('userData'), RUNNING_MARK);
    // "Turn Ava off" holds across a login: only his own opening of Ava turns it back on
    let previous: string | null = null;
    try {
      previous = readFileSync(mark, 'utf8');
    } catch {
      // First run, or no mark: not off
    }
    const before = readMark(previous);
    if (before.state === 'off' && settings.wasOpenedAtLogin) {
      log('stayed off at login: he turned Ava off');
      app.exit(0);
      return;
    }
    writeMark('running');
  }
  // The Mac is shutting down or logging out: the watcher waits, so it never holds that up
  powerMonitor.on('shutdown', () => {
    if (quitReason === 'quit') quitReason = 'shutdown';
  });
  app.on('will-quit', () => {
    writeMark(quitReason);
    log('quit', { why: quitReason });
  });
  startup = new Startup({
    file: join(app.getPath('userData'), 'startup.json'),
    items: {
      set: options => app.setLoginItemSettings(options),
      get: options => app.getLoginItemSettings(options),
    } as LoginItems,
    packaged: app.isPackaged,
    watcher: app.isPackaged
      ? new WatcherAgent({
          home: homedir(),
          uid: process.getuid?.() ?? 501,
          executable: process.execPath,
          exec: (command, args) =>
            new Promise(resolve =>
              execFile(command, args, { timeout: 15_000 }, (error, stdout) =>
                resolve({
                  code: error ? Number((error as { code?: number }).code ?? 1) || 1 : 0,
                  stdout: String(stdout),
                }),
              ),
            ),
          readFile: path => readFile(path, 'utf8').catch(() => null),
          writeFile: async (path, text) => {
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, text, { mode: 0o644 });
          },
          remove: path => rm(path, { force: true }),
        })
      : undefined,
  });
  registerIpc();
  booted = true;
  startHost();
  createWindow();
  keepRunning();
  keepAwake();
  // The Mac voice's first render after start-up is slow (the speech engine loads): done now, not on her first answer
  setTimeout(() => void macSpeech.warm(), 3000);
  app.on('activate', () => {
    if (!window) createWindow();
  });
});

// Keeping Ava on (keep-running.ts): a newer Ava.app installed beside this one, and the watcher macOS should be running
let newBuild = false;
// Kept, so the notice is not collected before he clicks it
let notice: Notification | null = null;
let startedStamp: string | null = null;
let watcherRepairedAt: number | null = null;
const NEW_BUILD_EVERY_MS = 60_000;
const WATCHER_CHECK_EVERY_MS = 5 * 60_000;

function bundlePath(): string | null {
  return app.isPackaged ? bundleOf(app.getAppPath()) : null;
}

function stampOnDisk(): string | null {
  const bundle = bundlePath();
  if (!bundle) return null;
  try {
    return buildStamp(statSync(join(bundle, 'Contents', 'Info.plist')));
  } catch {
    return null;
  }
}

async function watcherView() {
  const expected = app.isPackaged && (await startup.wanted());
  const text = await readFile(join(app.getPath('userData'), WATCHER_BEAT), 'utf8').catch(() => null);
  return watcherHealth(text, Date.now(), expected);
}

async function checkWatcher(): Promise<void> {
  const health = await watcherView();
  const now = Date.now();
  if (!shouldRepairWatcher({ health, repairedAt: watcherRepairedAt, now })) return;
  if (await startup.repairWatcher()) {
    watcherRepairedAt = now;
    log('watcher started again', { seenAt: health.seenAt });
  }
}

async function brainBusy(): Promise<boolean> {
  try {
    const status = await brain.status();
    return status.queued > 0 || (status.working ?? 0) > 0;
  } catch {
    // Ava Brain does not answer: a restart starts it again, so it is no reason to wait
    return false;
  }
}

function keepRunning(): void {
  if (!app.isPackaged) return;
  startedStamp = stampOnDisk();
  // A new build: the watcher's plain LaunchAgent names Ava.app by path, so it needs nothing; apply() only makes sure
  // it is there and that the old SMAppService one (killed by macOS after each update) is gone
  const stampFile = join(app.getPath('userData'), 'watcher-build.json');
  void readFile(stampFile, 'utf8')
    .catch(() => null)
    .then(async text => {
      if (startedStamp && text !== startedStamp) {
        const view = await startup.apply();
        log('new build: watcher checked', { watcher: view.watcher });
        await writeFile(stampFile, startedStamp, { mode: 0o600 });
      }
    });
  // Two minutes in, then now and then: a watcher whose heartbeat has gone quiet is started again
  setTimeout(() => void checkWatcher(), 2 * 60_000);
  setInterval(() => void checkWatcher(), WATCHER_CHECK_EVERY_MS);
  setInterval(() => {
    if (!newBuild && newBuildInstalled(startedStamp, stampOnDisk())) {
      newBuild = true;
      log('new build installed');
      if (trayState) refreshTray(trayState);
      if (Notification.isSupported()) {
        notice = new Notification({
          title: 'A new Ava is installed',
          body: 'Click to restart now. If you step away for 5 minutes, Ava restarts by itself.',
        });
        notice.on('click', () => restartAva('new build'));
        notice.show();
      }
    }
    if (newBuild) {
      void brainBusy().then(busy => {
        if (restartNow({ newBuild, busy, idleSeconds: powerMonitor.getSystemIdleTime() }))
          restartAva('new build, idle');
      });
    }
  }, NEW_BUILD_EVERY_MS);
}

// Keeping the Mac awake while Ava works (stay-awake.ts, #434)
let awake: AwakeState = { hold: false, why: 'idle', working: 0 };
let awakeOn = true;
let blocker: number | null = null;

const stayAwakePath = () => join(app.getPath('userData'), STAY_AWAKE_FILE);
const stayAwakeView = () => ({ on: awakeOn, hold: awake.hold, line: awakeLine(awake) });

function batteryNow(): Promise<number | null> {
  return new Promise(resolve =>
    execFile('/usr/bin/pmset', ['-g', 'batt'], { timeout: 5_000 }, (error, stdout) =>
      resolve(error ? null : batteryPercent(String(stdout))),
    ),
  );
}

async function brainWorking(): Promise<number | null> {
  try {
    const status = await brain.status();
    // An older Ava Brain says only what waits for the browser
    return status.working ?? status.queued;
  } catch {
    return null;
  }
}

// One check at a time; a check asked for while one runs (his switch) runs again right after it, with what he set
let checkingAwake: Promise<void> | null = null;
let awakeAgain = false;
function checkAwake(): Promise<void> {
  if (checkingAwake) {
    awakeAgain = true;
    return checkingAwake;
  }
  checkingAwake = (async () => {
    do {
      awakeAgain = false;
      await checkAwakeOnce();
    } while (awakeAgain);
  })()
    .catch(error => log('stay awake check failed', { error: String(error) }))
    .finally(() => {
      checkingAwake = null;
    });
  return checkingAwake;
}

async function checkAwakeOnce(): Promise<void> {
  awakeOn = (await loadDurable(stayAwakePath(), STAY_AWAKE_DEFAULTS)).on;
  const working = awakeOn ? await brainWorking() : 0;
  const onBattery = powerMonitor.isOnBatteryPower();
  const next = awakeState({ on: awakeOn, working, onBattery, battery: onBattery ? await batteryNow() : null });
  const was = awake.hold;
  awake = next;
  if (next.hold && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!next.hold && blocker !== null) {
    if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
    blocker = null;
  }
  if (was !== next.hold) {
    log(next.hold ? 'keeping the Mac awake' : 'letting the Mac sleep', { why: next.why, working: next.working });
    if (trayState) refreshTray(trayState);
  }
}

function keepAwake(): void {
  void checkAwake();
  setInterval(() => void checkAwake(), AWAKE_CHECK_MS);
  // Back from sleep (a lid closed, a low battery): the hold is checked at once
  powerMonitor.on('resume', () => void checkAwake());
}

/** Restarts Ava: this one quits the usual way (Ava Brain stops cleanly), then the Ava.app on disk opens. */
let restarting = false;
function restartAva(why: string): void {
  if (restarting) return;
  restarting = true;
  quitReason = 'restart';
  log('restarting', { why });
  const bundle = bundlePath();
  if (!bundle) {
    app.relaunch();
    app.quit();
    return;
  }
  spawn(
    '/bin/sh',
    [
      '-c',
      // Opened again unless he chose "Turn Ava off" while it was restarting
      'while kill -0 "$1" 2>/dev/null; do sleep 0.5; done; grep -q \'"state":"off"\' "$3" 2>/dev/null || open "$2"',
      'ava-restart',
      String(process.pid),
      bundle,
      mark ?? '/nonexistent',
    ],
    { detached: true, stdio: 'ignore' },
  ).unref();
  app.quit();
}

/** "Turn Ava off": the one way to close Ava that its watcher respects, until he opens Ava himself. */
async function turnOff(): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Turn Ava off', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Turn Ava off?',
    detail:
      'Ava and Ava Brain stop, and nothing opens them again until you open Ava yourself. WhatsApp is not answered while Ava is off. To restart Ava instead, choose Restart Ava.',
  });
  if (response !== 0) return;
  quitReason = 'off';
  log('turned off');
  // Not opened at login either; his own opening of Ava puts it back (startup.apply, when Ava Brain starts)
  try {
    app.setLoginItemSettings({ openAtLogin: false });
  } catch {
    // The mark still keeps Ava closed when macOS says it was opened at login
  }
  app.quit();
}

// The window closing leaves Ava in the tray, with Ava Brain running; Quit stops both
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
let quitting = false;
// The watcher's mark (watch.ts): 'running' while Ava runs, then why it went. A plain quit comes back
let mark: string | null = null;
let quitReason: MarkState = 'quit';
function writeMark(state: MarkState): void {
  if (!mark) return;
  try {
    writeFileSync(mark, writeMarkText(state, process.pid, Date.now()), { mode: 0o600 });
  } catch {
    // The watcher then reads the last mark
  }
}

for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) {
  process.on(signal, () => {
    log('stopped by a signal', { signal });
    app.quit();
  });
}
app.on('child-process-gone', (_event, details) => log('helper ended', { type: details.type, reason: details.reason }));
app.on('render-process-gone', (_event, _contents, details) => log('window ended', { reason: details.reason }));
app.on('before-quit', event => {
  // Written first: even if stopping Ava Brain then hangs and he forces it, the watcher knows why Ava went
  writeMark(quitReason);
  if (quitting || !host) return;
  log('quitting');
  event.preventDefault();
  quitting = true;
  void host.close().finally(() => app.quit());
});

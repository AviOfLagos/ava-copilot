import { contextBridge, ipcRenderer } from 'electron';
import type { AvaBridge } from '../shared/ipc';
import { IPC } from '../shared/ipc';
import type { LiveEvent } from '../shared/live';
import type { OpenTarget } from '../shared/targets';
import type { TextSizeChange } from '../shared/text-size';

// The whole of what the window can reach: these calls, nothing of Node or Electron itself
const bridge: AvaBridge = {
  brainStatus: () => ipcRenderer.invoke(IPC.brainStatus),
  view: (path, body) => ipcRenderer.invoke(IPC.view, path, body),
  send: (chatId, text) => ipcRenderer.invoke(IPC.send, chatId, text),
  replies: after => ipcRenderer.invoke(IPC.replies, after),
  startSeq: () => ipcRenderer.invoke(IPC.startSeq),
  appearance: () => ipcRenderer.invoke(IPC.appearance),
  setAppearance: changes => ipcRenderer.invoke(IPC.setAppearance, changes),
  systemDark: () => ipcRenderer.invoke(IPC.systemDark),
  keys: () => ipcRenderer.invoke(IPC.keys),
  keysAnswer: (id, answer) => ipcRenderer.invoke(IPC.keysAnswer, id, answer),
  keysAgent: (name, off) => ipcRenderer.invoke(IPC.keysAgent, name, off),
  agents: () => ipcRenderer.invoke(IPC.agents),
  agentCommand: command => ipcRenderer.invoke(IPC.agentCommand, command),
  model: () => ipcRenderer.invoke(IPC.model),
  setModel: (model, key) => ipcRenderer.invoke(IPC.setModel, model, key),
  update: () => ipcRenderer.invoke(IPC.update),
  updateCheck: () => ipcRenderer.invoke(IPC.updateCheck),
  updateInstall: () => ipcRenderer.invoke(IPC.updateInstall),
  updateAuto: on => ipcRenderer.invoke(IPC.updateAuto, on),
  ready: () => ipcRenderer.invoke(IPC.ready),
  readyMicrophone: () => ipcRenderer.invoke(IPC.readyMicrophone),
  macPermissions: () => ipcRenderer.invoke(IPC.macPermissions),
  macPermissionFix: which => ipcRenderer.invoke(IPC.macPermissionFix, which),
  readyShow: id => ipcRenderer.invoke(IPC.readyShow, id),
  readyDone: () => ipcRenderer.invoke(IPC.readyDone),
  startup: () => ipcRenderer.invoke(IPC.startup),
  setStartup: on => ipcRenderer.invoke(IPC.setStartup, on),
  keepRunning: () => ipcRenderer.invoke(IPC.keepRunning),
  stayAwake: () => ipcRenderer.invoke(IPC.stayAwake),
  setStayAwake: (on: boolean) => ipcRenderer.invoke(IPC.setStayAwake, on),
  restart: () => ipcRenderer.invoke(IPC.restart),
  transcribe: (id, language, samples) => ipcRenderer.invoke(IPC.transcribe, id, language, samples),
  listenReady: language => ipcRenderer.invoke(IPC.listenReady, language),
  openBrowser: () => ipcRenderer.invoke(IPC.openBrowser),
  openChatWindow: chatId => ipcRenderer.invoke(IPC.openChatWindow, chatId),
  chatWindow: (chatId, action) => ipcRenderer.invoke(IPC.chatWindow, chatId, action),
  choosePaths: kind => ipcRenderer.invoke(IPC.choosePaths, kind),
  speak: (text, voice, lang, rate) => ipcRenderer.invoke(IPC.speak, text, voice, lang, rate),
  speakStop: () => ipcRenderer.invoke(IPC.speakStop),
  endOfTurn: samples => ipcRenderer.invoke(IPC.endOfTurn, samples),
  liveStart: options => ipcRenderer.invoke(IPC.liveStart, options),
  liveAudio: samples => ipcRenderer.send(IPC.liveAudio, samples),
  liveToolResult: (id, result) => ipcRenderer.send(IPC.liveToolResult, id, result),
  liveStop: () => ipcRenderer.invoke(IPC.liveStop),
  onLive: listener => {
    const handler = (_event: unknown, event: LiveEvent) => listener(event);
    ipcRenderer.on(IPC.liveEvent, handler);
    return () => ipcRenderer.removeListener(IPC.liveEvent, handler);
  },
  takeZoomFold: () => ipcRenderer.invoke(IPC.takeZoomFold),
  onTextSize: listener => {
    const handler = (_event: unknown, change: TextSizeChange) => listener(change);
    ipcRenderer.on(IPC.textSize, handler);
    return () => ipcRenderer.removeListener(IPC.textSize, handler);
  },
  onOpenTarget: listener => {
    const handler = (_event: unknown, target: OpenTarget) => listener(target);
    ipcRenderer.on(IPC.openTarget, handler);
    // A link that opened Ava before this page was there waits in the main process
    void ipcRenderer.invoke(IPC.takeOpenTarget).then((target: OpenTarget | null) => target && listener(target));
    return () => ipcRenderer.removeListener(IPC.openTarget, handler);
  },
  focusWindow: () => ipcRenderer.invoke(IPC.focusWindow),
  onSystemTheme: listener => {
    const handler = (_event: unknown, dark: boolean) => listener(dark);
    ipcRenderer.on(IPC.systemTheme, handler);
    return () => ipcRenderer.removeListener(IPC.systemTheme, handler);
  },
};

contextBridge.exposeInMainWorld('ava', bridge);

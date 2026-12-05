import { contextBridge, ipcRenderer } from 'electron';

const CHANNELS = [
  'providers:status', 'providers:install', 'providers:login', 'providers:saveKey', 'providers:deleteKey', 'providers:test',
  'projects:list', 'projects:create', 'projects:open', 'projects:export',
  'session:start', 'session:stop', 'session:changeConditions', 'session:ask', 'session:resume', 'session:rerun', 'session:changes', 'session:restore',
  'commands:list', 'commands:approve', 'commands:reject',
  'dialog:pickFile', 'dialog:pickFolder', 'shell:showFile', 'app:examples', 'app:defaultWorkspace', 'app:version', 'update:install',
] as const;
const EVENTS = ['project:changed', 'install:log', 'update:ready'] as const;

contextBridge.exposeInMainWorld('api', {
  call: (channel: string, ...args: unknown[]) => {
    if (!(CHANNELS as readonly string[]).includes(channel)) throw new Error(`허용하지 않은 요청: ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
  on: (event: string, cb: (payload: unknown) => void) => {
    if (!(EVENTS as readonly string[]).includes(event)) throw new Error(`허용하지 않은 알림: ${event}`);
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
});

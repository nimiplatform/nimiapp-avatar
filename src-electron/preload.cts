import { contextBridge, ipcRenderer } from 'electron';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });
type Cursor = { x: number; y: number };
contextBridge.exposeInMainWorld('avatarWindow', {
  control: (action: string, pointerId?: number, dx?: number, dy?: number) => {
    if (action === 'move') ipcRenderer.send('avatar:panel', action, pointerId, dx, dy);
    else if (action === 'grab' || action === 'drop') ipcRenderer.send('avatar:panel', action, pointerId);
    else ipcRenderer.send('avatar:panel', action);
  },
  observePointer: (onChange: (cursor: Cursor | undefined, sampledAt: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, cursor: Cursor | undefined, sampledAt: number) =>
      onChange(cursor, sampledAt);
    ipcRenderer.on('avatar:pointer', listener);
    return () => {
      ipcRenderer.removeListener('avatar:pointer', listener);
    };
  },
  observeMenu: (onChange: (action: 'controls' | 'center') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (action === 'controls' || action === 'center') onChange(action);
    };
    ipcRenderer.on('avatar:menu', listener);
    return () => {
      ipcRenderer.removeListener('avatar:menu', listener);
    };
  },
  observeScreenMove: (onChange: (available: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, available: boolean) =>
      onChange(available === true);
    ipcRenderer.on('avatar:can-move-screen', listener);
    ipcRenderer.send('avatar:panel', 'screen-move-available');
    return () => ipcRenderer.removeListener('avatar:can-move-screen', listener);
  },
  observe: (onChange: (visible: boolean, cursor?: Cursor) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean, cursor?: Cursor) =>
      onChange(visible, cursor);
    ipcRenderer.on('avatar:visibility', listener);
    return () => ipcRenderer.removeListener('avatar:visibility', listener);
  },
});

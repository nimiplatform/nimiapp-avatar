import { contextBridge, ipcRenderer } from 'electron';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });
type Cursor = { x: number; y: number };
contextBridge.exposeInMainWorld('avatarWindow', {
  control: (action: string) => ipcRenderer.send('avatar:panel', action),
  observe: (onChange: (visible: boolean, cursor?: Cursor) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean, cursor?: Cursor) =>
      onChange(visible, cursor);
    ipcRenderer.on('avatar:visibility', listener);
    return () => ipcRenderer.removeListener('avatar:visibility', listener);
  },
});

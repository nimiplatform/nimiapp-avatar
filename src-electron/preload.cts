import { contextBridge, ipcRenderer } from 'electron';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });
contextBridge.exposeInMainWorld('avatarWindow', {
  control: (action: string) => ipcRenderer.send('avatar:panel', action),
  observe: (onChange: (visible: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean) => onChange(visible);
    ipcRenderer.on('avatar:visibility', listener);
    return () => ipcRenderer.removeListener('avatar:visibility', listener);
  },
});

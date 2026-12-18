import { contextBridge, ipcRenderer } from 'electron';
import type { ControlAction, ControlSettings } from './control-actions.ts';

let render: ((value: ControlSettings) => void) | undefined;
let state: ControlSettings | undefined;
ipcRenderer.on('controls:state', (_event, value: ControlSettings) => {
  state = value;
  render?.(value);
});
contextBridge.exposeInMainWorld('controls', {
  observe: (listener: (value: ControlSettings) => void) => {
    render = listener;
    if (state) listener(state);
  },
  act: (action: ControlAction) => ipcRenderer.send('controls:action', action),
});

import { BrowserWindow, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commands, settings, type ControlSettings, type ControlAction } from './control-actions.ts';
import { controlBounds } from './placement.ts';

export function attachControlWindow(panel: BrowserWindow, dir: string, trusted: (url: string) => boolean) {
  const url = pathToFileURL(join(dir, 'controls.html')).href;
  let tools: BrowserWindow | undefined;
  let generation: string | undefined;
  let state: ControlSettings | undefined;
  let ready = false;
  let focusRequested = false;
  function close() {
    const window = tools;
    tools = undefined;
    ready = false;
    focusRequested = false;
    if (window && !window.isDestroyed()) window.destroy();
  }
  function bounds() {
    const frame = panel.getBounds();
    const { workArea } = screen.getDisplayMatching(frame);
    const height = state?.display
      ? 370 + (state.limitedMouth ? 40 : 0) + (state.disconnected ? 44 : 0)
      : state?.active
        ? 246 + (state.limitedMouth ? 40 : 0)
        : 188;
    return controlBounds(frame, workArea, height);
  }
  const place = () => {
    if (tools && !panel.isDestroyed()) tools.setBounds(bounds());
  };
  function valid(event: Electron.IpcMainEvent, owner: BrowserWindow) {
    return (
      !owner.isDestroyed() &&
      event.sender === owner.webContents &&
      event.senderFrame === event.sender.mainFrame
    );
  }
  function parent(event: Electron.IpcMainEvent) {
    return valid(event, panel) && trusted(event.sender.getURL());
  }
  const update = (event: Electron.IpcMainEvent, id: string, fields: Record<string, unknown>) => {
    if (
      !parent(event) ||
      typeof id !== 'string' ||
      !id ||
      !fields ||
      !settings.every((key) => typeof fields[key] === 'boolean')
    )
      return;
    if (id !== generation) close();
    generation = id;
    state = Object.fromEntries(settings.map((key) => [key, fields[key]])) as ControlSettings;
    if (ready && tools) {
      const next = bounds();
      if (tools.getBounds().height !== next.height) tools.setBounds(next);
      tools.webContents.send('controls:state', state);
    }
  };
  function show() {
    if (!ready || !tools || !panel.isVisible()) return;
    if (focusRequested) tools.show();
    else tools.showInactive();
    focusRequested = false;
  }
  const open = (event: Electron.IpcMainEvent, focus: boolean) => {
    if (!parent(event) || !panel.isVisible() || panel.isMinimized() || !generation || !state) return;
    focusRequested ||= focus === true;
    if (tools) {
      show();
      return;
    }
    const window = new BrowserWindow({
      ...bounds(),
      parent: panel,
      show: false,
      frame: false,
      resizable: false,
      fullscreenable: false,
      minimizable: false,
      skipTaskbar: true,
      transparent: true,
      hasShadow: false,
      title: '桌面伙伴控制台',
      webPreferences: {
        preload: join(dir, 'controls-preload.cjs'),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        partition: 'avatar-controls',
      },
    });
    tools = window;
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (e) => e.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_web, _permission, allow) => allow(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.once('closed', () => {
      if (window === tools) {
        tools = undefined;
        ready = false;
        focusRequested = false;
      }
    });
    window.webContents.once('did-finish-load', () => {
      if (window !== tools || window.webContents.getURL() !== url) return;
      ready = true;
      window.webContents.send('controls:state', state);
      show();
    });
    void window.loadURL(url).catch(() => {
      if (tools === window) close();
    });
  };
  const act = (event: Electron.IpcMainEvent, action: ControlAction) => {
    if (
      !tools ||
      !valid(event, tools) ||
      event.sender.getURL() !== url ||
      !commands.includes(action) ||
      !ready ||
      !generation ||
      !panel.isVisible() ||
      !trusted(panel.webContents.getURL())
    )
      return;
    if (action === 'close') {
      close();
      return;
    }
    if (action === 'center' || action === 'switch' || action === 'stop') {
      close();
      panel.show();
    }
    panel.webContents.send('avatar:control-action', generation, action);
  };
  ipcMain.on('avatar:control-state', update);
  ipcMain.on('avatar:control-open', open);
  ipcMain.on('controls:action', act);
  panel.on('hide', close);
  panel.on('minimize', close);
  panel.webContents.on('did-start-navigation', close);
  screen.on('display-metrics-changed', place);
  panel.once('closed', () => {
    close();
    ipcMain.off('avatar:control-state', update);
    ipcMain.off('avatar:control-open', open);
    ipcMain.off('controls:action', act);
    screen.off('display-metrics-changed', place);
  });
  return place;
}

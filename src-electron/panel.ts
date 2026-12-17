import { BrowserWindow, ipcMain, powerMonitor, screen } from 'electron';
import { companionBounds } from './placement.ts';

export function attachPanel(panel: BrowserWindow, trusted: (url: string) => boolean) {
  let scale = 1;
  let dragging: { dx: number; dy: number } | undefined;
  let suspended = false;
  let ignored = false;
  function interactive(enabled: boolean) {
    if (ignored === !enabled || panel.isDestroyed()) return;
    ignored = !enabled;
    panel.setIgnoreMouseEvents(ignored, { forward: true });
  }
  function fit() {
    if (panel.isDestroyed()) return;
    const bounds = panel.getBounds();
    panel.setBounds(companionBounds(bounds, screen.getDisplayMatching(bounds).workArea, scale));
  }
  function publish() {
    if (panel.isDestroyed()) return;
    const visible = panel.isVisible() && !panel.isMinimized() && !suspended;
    if (!visible) {
      dragging = undefined;
      interactive(true);
    }
    panel.webContents.send('avatar:visibility', visible);
  }
  const suspend = () => {
    suspended = true;
    publish();
  };
  const resume = () => {
    suspended = false;
    fit();
    publish();
  };
  function move() {
    if (!dragging) return;
    const cursor = screen.getCursorScreenPoint();
    panel.setPosition(cursor.x - dragging.dx, cursor.y - dragging.dy);
  }
  function end() {
    if (!dragging) return;
    dragging = undefined;
    fit();
  }
  const command = (event: Electron.IpcMainEvent, action: unknown) => {
    if (
      panel.isDestroyed() ||
      event.sender !== panel.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !trusted(event.sender.getURL())
    )
      return;
    switch (action) {
      case 'interactive':
        interactive(true);
        break;
      case 'pass':
        if (!dragging) interactive(false);
        break;
      case 'hide':
        panel.hide();
        break;
      case 'recall':
        if (suspended) return;
        fit();
        if (panel.isMinimized()) panel.restore();
        panel.showInactive();
        publish();
        break;
      case 'pin':
        panel.setAlwaysOnTop(true);
        break;
      case 'unpin':
        panel.setAlwaysOnTop(false);
        break;
      case 'larger':
        scale = Math.min(1.5, scale + 0.15);
        fit();
        break;
      case 'smaller':
        scale = Math.max(0.8, scale - 0.15);
        fit();
        break;
      case 'grab': {
        if (ignored || !panel.isVisible()) return;
        const cursor = screen.getCursorScreenPoint();
        const [x, y] = panel.getPosition();
        dragging = { dx: cursor.x - x, dy: cursor.y - y };
        break;
      }
      case 'move':
        move();
        break;
      case 'drop':
        end();
        break;
      case 'quit':
        panel.close();
        break;
    }
  };
  ipcMain.on('avatar:panel', command);
  panel.on('hide', publish);
  panel.on('show', publish);
  panel.on('minimize', publish);
  panel.on('restore', publish);
  panel.on('blur', end);
  screen.on('display-removed', fit);
  screen.on('display-metrics-changed', fit);
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', resume);
  powerMonitor.on('lock-screen', suspend);
  powerMonitor.on('unlock-screen', resume);
  panel.once('closed', () => {
    ipcMain.off('avatar:panel', command);
    screen.off('display-removed', fit);
    screen.off('display-metrics-changed', fit);
    powerMonitor.off('suspend', suspend);
    powerMonitor.off('resume', resume);
    powerMonitor.off('lock-screen', suspend);
    powerMonitor.off('unlock-screen', resume);
  });
  fit();
}

import { BrowserWindow, ipcMain, powerMonitor, screen } from 'electron';
import { adjacentScale, companionBounds, moveBetweenWorkAreas, type WindowScale } from './placement.ts';

export function attachPanel(panel: BrowserWindow, trusted: (url: string) => boolean) {
  let scale: WindowScale = 1;
  let dragging: { dx: number; dy: number } | undefined;
  let suspended = false;
  let locked = false;
  const visible = () => !suspended && !locked && panel.isVisible() && !panel.isMinimized();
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
  function localCursor() {
    // The renderer only receives a point inside its own client area.
    const bounds = panel.getContentBounds();
    const cursor = screen.getCursorScreenPoint();
    const x = cursor.x - bounds.x,
      y = cursor.y - bounds.y;
    if (x < 0 || x >= bounds.width || y < 0 || y >= bounds.height) return;
    const zoom = panel.webContents.getZoomFactor();
    return { x: x / zoom, y: y / zoom };
  }
  function publish() {
    if (panel.isDestroyed()) return;
    const showing = visible();
    if (!showing) {
      dragging = undefined;
      interactive(true);
    }
    panel.webContents.send('avatar:visibility', showing, showing ? localCursor() : undefined);
  }
  // Screen lock and system sleep can overlap and end in either order.
  const lock = () => {
    locked = true;
    publish();
  };
  const unlock = () => {
    locked = false;
    publish();
  };
  const suspend = () => {
    suspended = true;
    publish();
  };
  const resume = () => {
    suspended = false;
    fit();
    publish();
  };
  function publishScreenMove() {
    if (!panel.isDestroyed())
      panel.webContents.send('avatar:can-move-screen', screen.getAllDisplays().length > 1);
  }
  function displayRemoved() {
    dragging = undefined;
    fit();
    publishScreenMove();
  }
  function nextScreen() {
    if (dragging || !visible()) return;
    const displays = screen.getAllDisplays();
    if (displays.length < 2) return;
    const bounds = panel.getBounds();
    const current = screen.getDisplayMatching(bounds);
    const index = displays.findIndex((display) => display.id === current.id);
    if (index < 0) return;
    const next = displays[(index + 1) % displays.length];
    panel.setBounds(moveBetweenWorkAreas(bounds, current.workArea, next.workArea, scale));
  }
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
        if (!dragging && visible()) interactive(false);
        break;
      case 'hide':
        panel.hide();
        break;
      case 'recall':
        if (suspended || locked) return;
        fit();
        if (panel.isMinimized()) panel.restore();
        panel.showInactive();
        publish();
        break;
      case 'screen-move-available':
        publishScreenMove();
        break;
      case 'next-screen':
        nextScreen();
        break;
      case 'pin':
        panel.setAlwaysOnTop(true);
        break;
      case 'unpin':
        panel.setAlwaysOnTop(false);
        break;
      case 'larger':
      case 'smaller':
        scale = adjacentScale(scale, action);
        fit();
        break;
      case 'grab': {
        if (ignored || !visible()) return;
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
  screen.on('display-added', publishScreenMove);
  screen.on('display-removed', displayRemoved);
  screen.on('display-metrics-changed', fit);
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', resume);
  powerMonitor.on('lock-screen', lock);
  powerMonitor.on('unlock-screen', unlock);
  panel.once('closed', () => {
    ipcMain.off('avatar:panel', command);
    screen.off('display-added', publishScreenMove);
    screen.off('display-removed', displayRemoved);
    screen.off('display-metrics-changed', fit);
    powerMonitor.off('suspend', suspend);
    powerMonitor.off('resume', resume);
    powerMonitor.off('lock-screen', lock);
    powerMonitor.off('unlock-screen', unlock);
  });
  fit();
}

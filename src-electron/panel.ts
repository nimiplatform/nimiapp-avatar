import { app, BrowserWindow, ipcMain, powerMonitor, screen } from 'electron';
import { adjacentScale, companionBounds, moveBetweenWorkAreas, type WindowScale } from './placement.ts';

export function attachPanel(
  panel: BrowserWindow,
  trusted: (url: string) => boolean,
  alignControls?: () => void,
) {
  let scale: WindowScale = 1;
  let dragging: { pointerId: number; origin: Electron.Rectangle } | undefined;
  let suspended = false;
  let locked = powerMonitor.getSystemIdleState(1) === 'locked';
  let hideRevision = 0;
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
    refreshPointer();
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
  // A stationary pointer gets a different client position when the window
  // moves. Coalesce native completion and command notifications. A hit-test
  // update is independent of the display grant and the media lifecycle.
  let pendingPointer: NodeJS.Immediate | undefined;
  function refreshPointer() {
    if (pendingPointer || dragging || panel.isDestroyed() || !visible()) return;
    pendingPointer = setImmediate(() => {
      pendingPointer = undefined;
      if (dragging || panel.isDestroyed() || !visible()) return;
      alignControls?.();
      const sampledAt = Date.now();
      panel.webContents.send('avatar:pointer', localCursor(), sampledAt);
    });
  }
  function publish() {
    if (panel.isDestroyed()) return;
    const showing = visible();
    if (!showing) {
      dragging = undefined;
      interactive(true);
    }
    panel.webContents.send('avatar:visibility', showing, showing ? localCursor() : undefined, hideRevision);
  }
  function blockRecall() {
    hideRevision++;
    publish();
  }
  // Screen lock and system sleep can overlap and end in either order.
  const lock = () => {
    locked = true;
    blockRecall();
  };
  const unlock = () => {
    locked = false;
    publish();
  };
  const suspend = () => {
    suspended = true;
    blockRecall();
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
    refreshPointer();
  }
  function move(pointerId: unknown, dx: unknown, dy: unknown) {
    if (!dragging || dragging.pointerId !== pointerId || !visible()) return;
    if (
      typeof dx !== 'number' ||
      !Number.isSafeInteger(dx) ||
      typeof dy !== 'number' ||
      !Number.isSafeInteger(dy)
    )
      return;
    // Always apply the total displacement from the original grab. A delayed
    // IPC sequence must not collapse into a single sample of the OS cursor.
    const { origin } = dragging;
    const x = origin.x + dx,
      y = origin.y + dy;
    if (
      !screen
        .getAllDisplays()
        .some(
          ({ workArea: area }) =>
            x < area.x + area.width &&
            x + origin.width > area.x &&
            y < area.y + area.height &&
            y + origin.height > area.y,
        )
    )
      return;
    panel.setPosition(x, y);
  }
  function end() {
    if (!dragging) return;
    dragging = undefined;
    fit();
  }
  // A tray quit and a window close must give the same renderer a chance
  // to release media and finish its outstanding private draft writes.
  let closing: NodeJS.Timeout | undefined;
  let released = false;
  // Home can bring the macOS process forward without a Dock reopen.
  // Restore this same window, including its picker after a handoff.
  function restorePanel() {
    if (closing || released || locked || suspended || panel.isDestroyed() || visible()) return;
    if (!trusted(panel.webContents.getURL()) || panel.webContents.isCrashed()) return;
    if (panel.isMinimized()) panel.restore();
    if (!panel.isVisible()) panel.show();
  }
  function finishClose() {
    if (!closing || panel.isDestroyed()) return;
    clearTimeout(closing);
    closing = undefined;
    released = true;
    panel.close();
  }
  panel.on('close', (event) => {
    if (released || panel.webContents.isCrashed() || !trusted(panel.webContents.getURL())) return;
    event.preventDefault();
    if (closing) return;
    // A stalled renderer cannot block normal exit indefinitely.
    closing = setTimeout(finishClose, 4000);
    panel.webContents.send('avatar:menu', 'quit');
  });
  const command = (
    event: Electron.IpcMainEvent,
    action: unknown,
    id?: unknown,
    dx?: unknown,
    dy?: unknown,
  ) => {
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
      case 'hide-idle':
        if (visible() && !dragging && !panel.isFocused() && !panel.getChildWindows().length) panel.hide();
        else publish();
        break;
      case 'hide':
        panel.hide();
        break;
      case 'recall':
        // The hide can reach the native window before its renderer sees it.
        if (id !== hideRevision || suspended || locked) {
          publish();
          return;
        }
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
        const pointerId = id;
        if (
          dragging ||
          ignored ||
          !visible() ||
          typeof pointerId !== 'number' ||
          !Number.isSafeInteger(pointerId) ||
          pointerId < 0
        )
          return;
        dragging = { pointerId, origin: panel.getBounds() };
        break;
      }
      case 'move':
        move(id, dx, dy);
        break;
      case 'drop':
        if (dragging?.pointerId === id) end();
        break;
      case 'quit':
        panel.close();
        break;
      case 'quit-ready':
        finishClose();
        break;
    }
  };
  ipcMain.on('avatar:panel', command);
  app.on('did-become-active', restorePanel);
  panel.webContents.on('did-finish-load', publish);
  panel.on('hide', blockRecall);
  panel.on('show', publish);
  panel.on('minimize', blockRecall);
  panel.on('restore', publish);
  panel.on('blur', end);
  panel.on('moved', refreshPointer);
  panel.on('resized', refreshPointer);
  screen.on('display-added', publishScreenMove);
  screen.on('display-removed', displayRemoved);
  screen.on('display-metrics-changed', fit);
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', resume);
  powerMonitor.on('lock-screen', lock);
  powerMonitor.on('unlock-screen', unlock);
  panel.once('closed', () => {
    clearTimeout(closing);
    if (pendingPointer) clearImmediate(pendingPointer);
    ipcMain.off('avatar:panel', command);
    app.off('did-become-active', restorePanel);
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

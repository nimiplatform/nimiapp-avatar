import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';

// Drive the actual IPC handlers with just Electron's window, display and
// power boundaries replaced. All screen coordinates exposed here are DIP.
const electron =
  'data:text/javascript,' +
  encodeURIComponent(`
  import {EventEmitter} from 'node:events';
  export const ipcMain=new EventEmitter(),screen=new EventEmitter(),powerMonitor=new EventEmitter();
  export class BrowserWindow {}
`);
const { ipcMain, screen, powerMonitor } = await import(electron);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === 'electron') return { url: electron, shortCircuit: true };
    return next(id, context);
  },
});
const { attachPanel } = await import('../src-electron/panel.ts');
hooks.deregister();

function windowTest(t, areas) {
  let rect = { x: 60, y: 70, width: 410, height: 680 },
    visible = true,
    minimized = false,
    ignored = false;
  const messages = [];
  const positions = [];
  const cursor = { x: 180, y: 144 };
  const panel = Object.assign(new EventEmitter(), {
    webContents: {
      mainFrame: {},
      getURL: () => 'app',
      getZoomFactor: () => 1.25,
      send: (_, value, position) => {
        messages.push(value);
        positions.push(position);
      },
    },
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => minimized,
    getPosition: () => [rect.x, rect.y],
    getBounds: () => ({ ...rect }),
    getContentBounds: () => ({ ...rect }),
    setPosition: (x, y) => {
      rect = { ...rect, x, y };
    },
    setBounds: (bounds) => {
      rect = bounds;
    },
    setIgnoreMouseEvents: (value, options) => {
      assert.equal(options.forward, true);
      ignored = value;
    },
    hide() {
      visible = false;
      this.emit('hide');
    },
    showInactive() {
      visible = true;
      this.emit('show');
    },
    minimize() {
      minimized = true;
      this.emit('minimize');
    },
    restore() {
      minimized = false;
      this.emit('restore');
    },
  });
  screen.getCursorScreenPoint = () => ({ ...cursor });
  screen.getDisplayMatching = ({ x, y, width, height }) =>
    areas.find(
      ({ workArea: a }) =>
        x + width / 2 >= a.x &&
        x + width / 2 < a.x + a.width &&
        y + height / 2 >= a.y &&
        y + height / 2 < a.y + a.height,
    ) ?? areas[0];
  const sender = panel.webContents;
  const send = (action, change) =>
    ipcMain.emit('avatar:panel', { sender, senderFrame: sender.mainFrame, ...change }, action);
  attachPanel(panel, (url) => url === 'app');
  t.after(() => panel.emit('closed'));
  return { panel, send, cursor, positions, bounds: () => rect, ignored: () => ignored, messages };
}

const primary = { scaleFactor: 2, workArea: { x: 0, y: 30, width: 1440, height: 840 } };
for (const neighbor of [
  { scaleFactor: 1, workArea: { x: -1920, y: -120, width: 1920, height: 1030 } },
  { scaleFactor: 1.25, workArea: { x: 1440, y: 30, width: 1536, height: 824 } },
  { scaleFactor: 1.5, workArea: { x: 0, y: -960, width: 1707, height: 920 } },
]) {
  test('drag, scale and recover after removing display at scale ' + neighbor.scaleFactor, (t) => {
    const areas = [primary, neighbor];
    const { send, bounds, cursor } = windowTest(t, areas);
    const { x, y } = neighbor.workArea;
    send('grab');
    cursor.x = x + 300;
    cursor.y = y + 130;
    send('move');
    send('drop');
    assert.deepEqual(bounds(), { x: x + 180, y: y + 56, width: 410, height: 680 });
    send('smaller');
    assert.deepEqual(bounds(), { x: x + 211, y: y + 158, width: 349, height: 578 });
    const before = bounds();
    send('larger', { senderFrame: {} });
    assert.deepEqual(bounds(), before);
    send('hide');
    send('grab');
    areas.pop();
    screen.emit('display-removed');
    send('move');
    send('recall');
    assert.ok(bounds().x >= 0 && bounds().x + 349 <= 1440);
    assert.ok(bounds().y >= 30 && bounds().y + 578 <= 870);
  });
}

test('wake and unlock are independent and neither restores a user-hidden window', (t) => {
  const { send, panel, ignored, messages } = windowTest(t, [primary]);
  send('pass');
  assert.equal(ignored(), true);
  for (const [first, second] of [
    ['resume', 'unlock-screen'],
    ['unlock-screen', 'resume'],
  ]) {
    powerMonitor.emit('lock-screen');
    powerMonitor.emit('suspend');
    assert.equal(ignored(), false);
    powerMonitor.emit(first);
    send('recall');
    assert.equal(messages.at(-1), false);
    send('pass');
    assert.equal(ignored(), false);
    powerMonitor.emit(second);
    assert.equal(messages.at(-1), true);
  }
  send('hide');
  powerMonitor.emit('suspend');
  powerMonitor.emit('resume');
  assert.equal(messages.at(-1), false);
  send('recall');
  assert.equal(messages.at(-1), true);
  panel.minimize();
  assert.equal(messages.at(-1), false);
  send('recall');
  assert.equal(messages.at(-1), true);
});

test('a pending move cannot pull a refitted window back onto a disconnected monitor', (t) => {
  const areas = [primary, { scaleFactor: 1, workArea: { x: -1900, y: -10, width: 1900, height: 1000 } }];
  const { send, cursor, bounds } = windowTest(t, areas);
  send('grab');
  cursor.x = -900;
  send('move');
  areas.pop();
  screen.emit('display-removed');
  const refitted = bounds();
  cursor.x = 1;
  send('move');
  assert.deepEqual(bounds(), refitted);
});

test('recall reports only in-window CSS coordinates, including zoom, and ignores hidden pointer changes', (t) => {
  const { send, positions, cursor, ignored, bounds } = windowTest(t, [primary]);
  send('recall');
  assert.deepEqual(positions.at(-1), { x: 96, y: 59.2 });
  send('hide');
  send('pass');
  assert.equal(ignored(), false);
  assert.equal(positions.at(-1), undefined);
  for (const x of [bounds().x - 1, bounds().x + bounds().width]) {
    cursor.x = x;
    send('recall');
    assert.equal(positions.at(-1), undefined);
  }
});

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
  export const app=new EventEmitter(),ipcMain=new EventEmitter(),screen=new EventEmitter(),powerMonitor=new EventEmitter();
  powerMonitor.getSystemIdleState=()=>'active';
  export class BrowserWindow {}
`);
const { app, ipcMain, screen, powerMonitor } = await import(electron);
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
  const pointers = [];
  const availability = [];
  const positions = [];
  let hideRevision = 0;
  const cursor = { x: 180, y: 144 };
  const panel = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      mainFrame: {},
      getURL: () => 'app',
      isCrashed: () => false,
      getZoomFactor: () => 1.25,
      send: (channel, ...args) => {
        if (channel === 'avatar:pointer') {
          pointers.push(args);
          return;
        }
        if (channel === 'avatar:can-move-screen') {
          availability.push(args);
          return;
        }
        const [value, position] = args;
        if (channel === 'avatar:visibility') hideRevision = args[2];
        messages.push(value);
        positions.push(position);
      },
    }),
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
    show() {
      this.showInactive();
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
  screen.getAllDisplays = () => [...areas];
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
  const send = (action, change, ...args) => {
    if (action === 'recall' && !args.length) args.push(hideRevision);
    ipcMain.emit('avatar:panel', { sender, senderFrame: sender.mainFrame, ...change }, action, ...args);
  };
  attachPanel(panel, (url) => url === 'app');
  t.after(() => panel.emit('closed'));
  return {
    panel,
    send,
    pointers,
    availability,
    cursor,
    positions,
    hideRevision: () => hideRevision,
    bounds: () => rect,
    ignored: () => ignored,
    messages,
  };
}

const primary = { scaleFactor: 2, workArea: { x: 0, y: 30, width: 1440, height: 840 } };
test('a hidden panel waits for its renderer to release the companion exactly once on normal quit', (t) => {
  const { panel, send, messages } = windowTest(t, [primary]);
  const preventDefault = t.mock.fn();
  panel.close = t.mock.fn(() => panel.emit('close', { preventDefault }));
  send('hide');
  send('quit-ready');
  assert.equal(panel.close.mock.callCount(), 0);
  send('quit');
  panel.close();
  app.emit('did-become-active');
  assert.equal(panel.isVisible(), false);
  assert.deepEqual(messages, [false, 'quit']);
  assert.equal(preventDefault.mock.callCount(), 2);
  send('quit-ready', { senderFrame: {} });
  assert.equal(panel.close.mock.callCount(), 2);
  send('quit-ready');
  send('quit-ready');
  assert.equal(panel.close.mock.callCount(), 3);
  assert.equal(preventDefault.mock.callCount(), 2);
});

test('a stalled panel cannot hold exit or call back after session teardown', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const reset of [true, false]) {
    const { panel } = windowTest(t, [primary]);
    panel.close = t.mock.fn();
    panel.emit('close', { preventDefault() {} });
    t.mock.timers.tick(2000);
    assert.equal(panel.close.mock.callCount(), 0);
    if (reset) panel.emit('closed');
    t.mock.timers.tick(2000);
    assert.equal(panel.close.mock.callCount(), reset ? 0 : 1);
  }
});

test('a crashed or untrusted document is never asked to release a session', (t) => {
  const { panel, messages } = windowTest(t, [primary]);
  const event = { preventDefault: () => assert.fail('close was delayed') };
  panel.webContents.isCrashed = () => true;
  panel.emit('close', event);
  panel.webContents.isCrashed = () => false;
  panel.webContents.getURL = () => 'other';
  panel.emit('close', event);
  assert.deepEqual(messages, []);
});

for (const neighbor of [
  { scaleFactor: 1, workArea: { x: -1920, y: -120, width: 1920, height: 1030 } },
  { scaleFactor: 1.25, workArea: { x: 1440, y: 30, width: 1536, height: 824 } },
  { scaleFactor: 1.5, workArea: { x: 0, y: -960, width: 1707, height: 920 } },
]) {
  test('drag, scale and recover after removing display at scale ' + neighbor.scaleFactor, (t) => {
    const areas = [primary, neighbor];
    const { send, bounds, cursor } = windowTest(t, areas);
    const { x, y } = neighbor.workArea;
    send('grab', {}, 7);
    cursor.x = x + 300;
    cursor.y = y + 130;
    send('move', {}, 7, cursor.x - 180, cursor.y - 144);
    send('drop', {}, 7);
    assert.deepEqual(bounds(), { x: x + 180, y: y + 56, width: 410, height: 680 });
    send('smaller');
    assert.deepEqual(bounds(), { x: x + 211, y: y + 158, width: 349, height: 578 });
    const before = bounds();
    send('larger', { senderFrame: {} });
    assert.deepEqual(bounds(), before);
    send('hide');
    send('grab', {}, 7);
    areas.pop();
    screen.emit('display-removed');
    send('move', {}, 7, 100, 120);
    send('recall');
    assert.ok(bounds().x >= 0 && bounds().x + 349 <= 1440);
    assert.ok(bounds().y >= 30 && bounds().y + 578 <= 870);
  });
}

test('the idle window only hides when unfocused, without a drag or its controls', (t) => {
  const { panel, send, messages } = windowTest(t, [primary]);
  panel.isFocused = () => true;
  panel.getChildWindows = () => [];
  send('hide-idle');
  panel.isFocused = () => false;
  panel.getChildWindows = () => [{}];
  send('hide-idle');
  panel.getChildWindows = () => [];
  send('grab', {}, 7);
  send('hide-idle');
  send('drop', {}, 7);
  send('hide-idle', { senderFrame: {} });
  assert.equal(panel.isVisible(), true);
  send('hide-idle');
  assert.deepEqual(messages, [true, true, true, false]);
  panel.showInactive();
  assert.equal(messages.at(-1), true);
});

test('reloading a hidden panel reports its current hide revision to the new renderer', (t) => {
  const { panel, messages, hideRevision, send } = windowTest(t, [primary]);
  panel.hide();
  const latest = hideRevision();
  messages.length = 0;
  panel.webContents.emit('did-finish-load');
  assert.deepEqual(messages, [false]);
  assert.equal(hideRevision(), latest);
  send('recall');
  assert.equal(messages.at(-1), true);
});

test('starting while the device is locked does not acknowledge a visible window', (t) => {
  t.mock.method(powerMonitor, 'getSystemIdleState', () => 'locked');
  const { panel, messages, send } = windowTest(t, [primary]);
  panel.showInactive();
  send('recall');
  assert.equal(messages.at(-1), false);
  powerMonitor.emit('unlock-screen');
  assert.equal(messages.at(-1), true);
});

for (const reason of ['hide', 'minimize', 'lock-screen', 'suspend']) {
  test('a native recall queued before ' + reason + ' cannot reveal the window', (t) => {
    const { panel, send, hideRevision, messages } = windowTest(t, [primary]);
    const device = reason === 'lock-screen' || reason === 'suspend';
    if (device) panel.hide();
    const queued = hideRevision();
    if (device) {
      powerMonitor.emit(reason);
      powerMonitor.emit(reason === 'lock-screen' ? 'unlock-screen' : 'resume');
    } else panel[reason]();
    send('recall', {}, queued);
    assert.equal(messages.at(-1), false);
    assert.equal(panel.isVisible() && !panel.isMinimized(), false);
    assert.notEqual(queued, hideRevision());
    send('recall');
    assert.equal(messages.at(-1), true);
  });
}

test('foreground activation returns the existing window only when it is safe to show', (t) => {
  const { panel, send, messages } = windowTest(t, [primary]);
  send('hide');
  powerMonitor.emit('lock-screen');
  app.emit('did-become-active');
  assert.equal(panel.isVisible(), false);
  powerMonitor.emit('unlock-screen');
  assert.equal(panel.isVisible(), false);
  app.emit('did-become-active');
  assert.equal(panel.isVisible(), true);
  const count = messages.length;
  app.emit('did-become-active');
  assert.equal(messages.length, count);
  panel.minimize();
  app.emit('did-become-active');
  assert.equal(panel.isMinimized(), false);
  panel.emit('closed');
  panel.hide();
  app.emit('did-become-active');
  assert.equal(panel.isVisible(), false);
});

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
    const previous = messages.length;
    send('recall');
    assert.equal(messages.length, previous + 1);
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
  send('grab', {}, 7);
  cursor.x = -900;
  send('move', {}, 7, -1080, 0);
  areas.pop();
  screen.emit('display-removed');
  const refitted = bounds();
  cursor.x = 1;
  send('move', {}, 7, -179, 0);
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

const retina = { ...primary, id: 40 };
const external = { id: 12, scaleFactor: 1, workArea: { x: -2560, y: -250, width: 2560, height: 1410 } };

test('keyboard move keeps relative travel and scale, then cycles across independently sized displays', (t) => {
  const third = { id: 78, scaleFactor: 1.5, workArea: { x: 1440, y: -60, width: 1710, height: 1020 } };
  const { send, panel, bounds, availability } = windowTest(t, [retina, external, third]);
  send('screen-move-available');
  assert.deepEqual(availability, [[true]]);
  send('smaller');
  // Leave one quarter of the available horizontal travel and half the vertical.
  panel.setBounds({ x: 273, y: 161, width: 349, height: 578 });
  send('next-screen');
  assert.deepEqual(bounds(), { x: -2007, y: 166, width: 349, height: 578 });
  send('next-screen');
  assert.deepEqual(bounds(), { x: 1780, y: 161, width: 349, height: 578 });
  send('next-screen');
  assert.deepEqual(bounds(), { x: 273, y: 161, width: 349, height: 578 });
  assert.deepEqual(availability, [[true]]);
});

test('display availability is boolean-only, responds to hotplug and rechecks each request', (t) => {
  const areas = [retina];
  const r = windowTest(t, areas);
  const start = r.bounds();
  r.send('screen-move-available');
  r.send('next-screen');
  assert.deepEqual(r.bounds(), start);
  areas.push(external);
  screen.emit('display-added');
  assert.deepEqual(r.availability, [[false], [true]]);
  r.send('next-screen', { senderFrame: {} });
  assert.deepEqual(r.bounds(), start);
  r.send('next-screen');
  assert.ok(r.bounds().x < 0);
  areas.pop();
  r.send('next-screen');
  screen.emit('display-removed');
  assert.equal(r.bounds().x, 0);
  assert.deepEqual(r.availability, [[false], [true], [false]]);
  r.panel.emit('closed');
  areas.push(external);
  screen.emit('display-added');
  assert.equal(r.availability.length, 3);
});

test('a keyboard move never interrupts dragging or recalls a hidden display, and fits small work areas', (t) => {
  const small = { id: 32, scaleFactor: 1.25, workArea: { x: 1440, y: 40, width: 380, height: 570 } };
  const { send, bounds } = windowTest(t, [retina, small]);
  const start = bounds();
  send('grab', {}, 7);
  send('next-screen');
  assert.deepEqual(bounds(), start);
  send('drop', {}, 7);
  send('hide');
  send('next-screen');
  assert.deepEqual(bounds(), start);
  send('recall');
  send('next-screen');
  assert.deepEqual(bounds(), small.workArea);
  send('next-screen');
  assert.deepEqual(bounds(), { x: 515, y: 110, width: 410, height: 680 });
});

const placed = () => new Promise((resolve) => setImmediate(resolve));

test('moving under a stationary pointer refreshes only the local hit, not media visibility', async (t) => {
  const { panel, send, cursor, bounds, pointers, messages } = windowTest(t, [retina, external]);
  await placed();
  const origin = bounds();
  pointers.length = 0;
  send('next-screen');
  await placed();
  assert.equal(pointers.length, 1);
  assert.equal(pointers[0][0], undefined);
  cursor.x = origin.x + 80;
  cursor.y = origin.y + 125;
  send('next-screen');
  panel.emit('moved');
  await placed();
  const local = pointers.at(-1)[0];
  assert.ok(Math.abs(local.x - 64) < 1 && Math.abs(local.y - 100) < 1);
  assert.equal(pointers.length, 2);
  assert.equal(typeof pointers.at(-1)[1], 'number');
  send('smaller');
  panel.emit('resized');
  await placed();
  assert.equal(pointers.length, 3);
  assert.deepEqual(pointers.at(-1)[0], {
    x: (cursor.x - bounds().x) / 1.25,
    y: (cursor.y - bounds().y) / 1.25,
  });
  assert.deepEqual(messages, []);
});

test('work area snap recomputes the released pointer and a subsequent hide cancels the probe', async (t) => {
  const { panel, send, cursor, bounds, pointers, messages } = windowTest(t, [primary]);
  await placed();
  pointers.length = 0;
  send('grab', {}, 7);
  cursor.x = 1300;
  send('move', {}, 7, 1120, 0);
  panel.emit('moved');
  await placed();
  assert.equal(pointers.length, 0);
  send('drop', {}, 7);
  await placed();
  assert.equal(bounds().x, 1030);
  assert.equal(pointers.length, 1);
  assert.deepEqual(pointers[0][0], { x: 216, y: 59.2 });
  assert.deepEqual(messages, []);
  panel.emit('resized');
  send('hide');
  await placed();
  assert.equal(pointers.length, 1);
  assert.deepEqual(messages, [false]);
});

test('delayed IPC reads the window origin only once, regardless of the later cursor location', (t) => {
  const { send, bounds } = windowTest(t, [primary]);
  send('grab', {}, 7);
  send('move', {}, 7, 43, -17);
  assert.deepEqual(bounds(), { x: 103, y: 53, width: 410, height: 680 });
  send('move', {}, 7, 101, -25);
  send('drop', {}, 7);
  assert.deepEqual(bounds(), { x: 161, y: 45, width: 410, height: 680 });
});

test('only a visible trusted grab can apply finite in-desktop offsets for its own pointer', (t) => {
  const { send, bounds, panel } = windowTest(t, [primary]);
  const original = bounds();
  send('move', {}, 7, 12, 23);
  send('grab', { senderFrame: {} }, 7);
  send('move', {}, 7, 12, 23);
  assert.deepEqual(bounds(), original);
  send('grab', {}, 7);
  send('grab', {}, 9);
  send('drop', {}, 9);
  send('move', {}, 9, 60, 30);
  send('move', { senderFrame: {} }, 7, 60, 30);
  for (const bad of [
    null,
    undefined,
    false,
    '20',
    {},
    NaN,
    Infinity,
    3.5,
    Number.MAX_SAFE_INTEGER,
    1e9,
    -1e9,
  ]) {
    send('move', {}, 7, bad, 30);
    send('move', {}, 7, 20, bad);
  }
  assert.deepEqual(bounds(), original);
  send('move', {}, 7, 100, 30);
  assert.equal(bounds().x, 160);
  panel.emit('blur');
  send('move', {}, 7, 122, 45);
  assert.equal(bounds().x, 160);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { settings } from '../src-electron/control-actions.ts';

const electron =
  'data:text/javascript,' +
  encodeURIComponent(`
import {EventEmitter} from 'node:events';
export const ipcMain=new EventEmitter(),screen=new EventEmitter();
export class BrowserWindow extends EventEmitter {
  static windows=[];
  destroyed=false;
  sent=[];
  constructor(options) {
    super();
    BrowserWindow.windows.push(this);
    this.frame=this.options=options;
    this.webContents=Object.assign(new EventEmitter(),{mainFrame:{},getURL:()=>this.url,send:(...value)=>this.sent.push(value),
      setWindowOpenHandler:handler=>this.create=handler,session:{setPermissionCheckHandler:fn=>this.permitted=fn,setPermissionRequestHandler:()=>{}}});
  }
  async loadURL(url){this.url=url}
  getBounds(){return this.frame}
  setBounds(bounds){this.frame=bounds}
  show(){this.focus='explicit'}
  showInactive(){this.focus='inactive'}
  isDestroyed(){return this.destroyed}
  destroy(){this.destroyed=true;this.emit('closed')}
}
`);
const { ipcMain, screen, BrowserWindow } = await import(electron);
const hook = registerHooks({
  resolve(name, context, next) {
    if (name === 'electron') return { url: electron, shortCircuit: true };
    return next(name, context);
  },
});
const { attachControlWindow } = await import('../src-electron/control-window.ts');
hook.deregister();

const frame = (win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
function host(t) {
  const area = { x: -1400, y: 20, width: 1400, height: 880 };
  screen.getDisplayMatching = () => ({ workArea: area });
  const panel = new BrowserWindow({ x: -1400, y: 120, width: 410, height: 680 });
  panel.url = 'file:///avatar/index.html';
  panel.isVisible = () => true;
  panel.isMinimized = () => false;
  const place = attachControlWindow(panel, '/avatar', (url) => url === 'file:///avatar/index.html');
  const update = (token = 'old') =>
    ipcMain.emit('avatar:control-state', frame(panel), token, {
      ...Object.fromEntries(settings.map((name) => [name, true])),
      message: 'private',
      name: 'secret',
      agentHandle: 'handle',
    });
  const open = (focus) => {
    ipcMain.emit('avatar:control-open', frame(panel), focus);
    return BrowserWindow.windows.at(-1);
  };
  t.after(() => {
    panel.destroy();
    BrowserWindow.windows.length = 0;
  });
  return { panel, area, place, open, update };
}

test('the controls receive only flags, use no Runtime bridge and stay beside the main window', (t) => {
  const { panel, area, open, update, place } = host(t);
  update();
  const dialog = open(false);
  const preferences = dialog.options.webPreferences;
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.preload, '/avatar/controls-preload.cjs');
  assert.equal(dialog.permitted(), false);
  assert.equal(dialog.create().action, 'deny');
  dialog.webContents.emit('did-finish-load');
  assert.equal(dialog.focus, 'inactive');
  assert.deepEqual(dialog.sent, [
    ['controls:state', Object.fromEntries(settings.map((name) => [name, true]))],
  ]);
  assert.ok(dialog.frame.x >= panel.frame.x + panel.frame.width);
  assert.equal(open(true), dialog);
  assert.equal(dialog.focus, 'explicit');
  panel.setBounds({ x: -410, y: 10, width: 410, height: 680 });
  place();
  assert.ok(dialog.frame.x + dialog.frame.width <= panel.frame.x);
  assert.ok(dialog.frame.y >= area.y);
  area.width = 290;
  area.height = 330;
  place();
  assert.deepEqual(dialog.frame, { x: area.x, y: area.y, width: 290, height: 330 });
});

test('switching owners closes the previous window and drops late and foreign commands', (t) => {
  const { panel, open, update } = host(t);
  update();
  const old = open(false);
  old.webContents.emit('did-finish-load');
  ipcMain.emit('controls:action', frame(old), 'quiet');
  assert.deepEqual(panel.sent, [['avatar:control-action', 'old', 'quiet']]);
  update('new');
  assert.equal(old.isDestroyed(), true);
  const current = open(false);
  current.webContents.emit('did-finish-load');
  ipcMain.emit('controls:action', frame(old), 'stop');
  ipcMain.emit('controls:action', frame(panel), 'quiet');
  ipcMain.emit('controls:action', { ...frame(current), senderFrame: {} }, 'stop');
  ipcMain.emit('controls:action', frame(current), 'unknown');
  const url = current.url;
  current.url = 'file:///untrusted.html';
  ipcMain.emit('controls:action', frame(current), 'quiet');
  assert.equal(panel.sent.length, 1);
  current.url = url;
  ipcMain.emit('controls:action', frame(current), 'portrait');
  assert.deepEqual(panel.sent.at(-1), ['avatar:control-action', 'new', 'portrait']);
  panel.emit('hide');
  assert.equal(current.isDestroyed(), true);
  ipcMain.emit('controls:action', frame(current), 'mute');
  assert.equal(panel.sent.length, 2);
});

test('closing the companion during a slow load cannot resurrect its controls', (t) => {
  const { panel, open, update } = host(t);
  update();
  const late = open(true);
  panel.destroy();
  late.webContents.emit('did-finish-load');
  assert.equal(late.isDestroyed(), true);
  assert.equal(late.focus, undefined);
  assert.equal(ipcMain.listenerCount('controls:action'), 0);
  assert.equal(screen.listenerCount('display-metrics-changed'), 0);
});

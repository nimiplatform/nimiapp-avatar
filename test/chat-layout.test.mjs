import assert from 'node:assert/strict';
import test from 'node:test';
import { openHistory } from '../src/chat-layout.ts';

function historyPane(t) {
  globalThis.window = new EventTarget();
  globalThis.getComputedStyle = () => ({
    paddingTop: '7px',
    paddingBottom: '7px',
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
  });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.getComputedStyle;
  });
  const pane = new EventTarget();
  pane.style = {};
  pane.getBoundingClientRect = () => ({ height: pane.limit });
  pane.move = (offset) => {
    pane.scrollTop = offset;
    pane.dispatchEvent(new Event('scroll'));
  };
  pane.resize = (limit, ...heights) => {
    pane.limit = limit;
    pane.scrollHeight = heights.reduce((a, b) => a + b) + 16;
    pane.clientHeight = limit - 2;
    let top = 0;
    for (const [i, height] of heights.entries()) {
      const row = rows[i] ??= { previousElementSibling: rows[i - 1] };
      const bounds = { top, bottom: top + height };
      row.getBoundingClientRect = () => bounds;
      top += height;
      pane.lastElementChild = row;
    }
    window.dispatchEvent(new Event('resize'));
  };
  const rows = [];
  pane.resize(245, 160, 60, 54, 101);
  return pane;
}

test('history refits whole bubbles and follows the same reply through window steps', (t) => {
  const pane = historyPane(t);
  const close = openHistory(pane);
  assert.equal(pane.style.height, '231px');
  assert.equal(pane.scrollTop, pane.scrollHeight);
  pane.resize(208, 160, 60, 54, 107);
  assert.equal(pane.style.height, '177px');
  assert.equal(pane.scrollTop, pane.scrollHeight);
  pane.resize(196, 160, 60, 54, 205);
  assert.equal(pane.style.height, '');
  assert.equal(pane.scrollTop, pane.scrollHeight);
  close();
  const position = pane.scrollTop;
  pane.resize(245, 160, 60, 54, 101);
  assert.equal(pane.scrollTop, position);
});

test('resizing preserves earlier reading and does not jump to an incoming message', (t) => {
  const pane = historyPane(t);
  const close = openHistory(pane);
  pane.move(42);
  pane.resize(208, 160, 60, 54, 107);
  assert.equal(pane.scrollTop, 42);
  pane.move(pane.scrollHeight - pane.clientHeight);
  pane.resize(196, 160, 60, 54, 120);
  assert.equal(pane.scrollTop, pane.scrollHeight);
  pane.move(pane.scrollHeight - pane.clientHeight);
  const previous = pane.scrollTop;
  pane.resize(245, 160, 60, 54, 120, 100);
  assert.equal(pane.scrollTop, previous);
  close();
});

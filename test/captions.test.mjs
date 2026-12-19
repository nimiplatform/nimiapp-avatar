import assert from 'node:assert/strict';
import test from 'node:test';
import {
  seedCanonicalConversationProjection,
  reduceCanonicalConversationEvent,
} from '@nimiplatform/kit/features/chat/headless';
import { captionLines, latestReadableId } from '../src/captions.ts';

const anchor = { conversationAnchorId: 'owner' };
const prior = {
  turnId: 'previous',
  messageId: 'earlier',
  role: 'assistant',
  partial: false,
  parts: [{ kind: 'text', text: '相同的文字' }],
};
const user = { ...prior, turnId: 'current', messageId: 'input', role: 'user' };
const prefix = { ...prior, turnId: 'current', messageId: 'reply', partial: true };
const completed = { ...prefix, partial: false };
function recover(status, messages, textTurnId = null) {
  return seedCanonicalConversationProjection({
    ...anchor,
    throughSequence: '8',
    state: { textTurnId },
    turns: [
      { turnId: prior.turnId, status: 'completed' },
      { turnId: user.turnId, status, terminalReason: status === 'interrupted' ? 'user_cancel' : null },
    ],
    messages: [prior, user, ...messages],
    actions: [],
    voices: [],
  });
}
function advance(projection, sequence, event) {
  return reduceCanonicalConversationEvent(projection, {
    ...anchor,
    turnId: user.turnId,
    sequence,
    ...event,
  }).projection;
}

test('an interrupted turn with no prefix keeps its input and a separate outcome after reopening', () => {
  const view = recover('interrupted', []);
  const compact = captionLines(view, false);
  assert.equal(compact.length, 2);
  assert.equal(compact[0].key, user.messageId);
  assert.equal(compact[0].label, '');
  assert.equal(compact[1].role, 'outcome');
  assert.equal(compact[1].text, '');
  assert.equal(compact[1].label, '回复已中断');
  assert.deepEqual(
    captionLines(view, true).map((row) => row.label),
    ['', '', '回复已中断'],
  );
  assert.equal(latestReadableId(view), undefined);
  assert.deepEqual(view.messages, [prior, user]);
  const empty = recover('interrupted', [{ ...prefix, parts: [] }]);
  assert.deepEqual(
    captionLines(empty, true).map((row) => row.label),
    ['', '', '回复已中断'],
  );
  assert.equal(latestReadableId(empty), undefined);
});

test('late saved prefix replaces the interruption notice without changing older equal text', () => {
  const stopped = advance(recover('active', []), '9', { type: 'turn-interrupted', reason: 'room_closed' });
  const saved = advance(stopped, '10', { type: 'message-committed', message: prefix });
  assert.deepEqual(
    captionLines(saved, true).map(({ key, label }) => [key, label]),
    [
      ['earlier', ''],
      ['input', ''],
      ['reply', '回复已中断'],
    ],
  );
  const stale = advance(saved, '8', { type: 'message-committed', message: completed });
  assert.equal(latestReadableId(stale), undefined);
  assert.deepEqual(captionLines(stale, false), captionLines(recover('interrupted', [prefix]), false));
});

test('committed text survives a later turn interruption and remains readable', () => {
  let view = recover('active', [prefix], user.turnId);
  view = advance(view, '9', { type: 'message-committed', message: completed });
  view = advance(view, '10', { type: 'turn-interrupted', reason: 'user_cancel' });
  view = advance(view, '11', { type: 'state-changed', state: { textTurnId: null } });
  assert.equal(latestReadableId(view), completed.messageId);
  assert.deepEqual(captionLines(view, false, { messageId: completed.messageId }), [
    { key: 'reply', role: 'assistant', text: '相同的文字', label: '', reading: true },
  ]);
  assert.deepEqual(
    captionLines(view, true).map((row) => row.label),
    ['', '', ''],
  );
});

test('a new request never inherits a clipped reply or the last interruption marker', () => {
  for (const status of ['completed', 'interrupted', 'failed']) {
    const previous = { ...prior, role: 'user' };
    const messages = status === 'completed' ? [prior, user] : [previous, user];
    const view = seedCanonicalConversationProjection({
      ...anchor, throughSequence: '8',
      state: { textTurnId: user.turnId },
      turns: [{ turnId: prior.turnId, status }, { turnId: user.turnId, status: 'active' }],
      messages, actions: [], voices: [],
    });
    assert.deepEqual(captionLines(view, false).map(row => row.key), [user.messageId]);
    const history = captionLines(view, true);
    assert.equal(history[0].key, prior.messageId);
    if (status !== 'completed') assert.equal(history[1].role, 'outcome');
    assert.equal(history.at(-1).key, user.messageId);
    const live = advance(view, '9', { type: 'text-delta', delta: '新回答' });
    assert.deepEqual(captionLines(live, false).map(row => row.role), ['user', 'assistant']);
  }
});

test('an admitted message with no reply shows the failure live and after reopen', () => {
  const live = advance(recover('active', [], user.turnId), '9', {
    type: 'turn-failed',
    reasonCode: 'AI_TEXT_OUTPUT_INCOMPLETE',
    message: 'private provider details',
  });
  for (const view of [live, recover('failed', [])]) {
    const compact = captionLines(view, false);
    assert.deepEqual(compact.map((r) => r.role), ['user', 'outcome']);
    assert.equal(compact[0].text, user.parts[0].text);
    assert.equal(compact[1].text, '');
    assert.equal(compact[1].label, '回复未完成');
    assert.deepEqual(captionLines(view, true).slice(-2), compact);
    assert.equal(latestReadableId(view), undefined);
    const saved = advance(view, '10', { type: 'message-committed', message: prefix });
    assert.deepEqual(captionLines(saved, false).map((r) => r.role), ['user', 'assistant']);
    assert.equal(captionLines(saved, false)[1].label, '回复未完成');
  }
});

test('failed, uncertain and live text are not presented as completed responses', () => {
  assert.equal(captionLines(recover('failed', [prefix]), false).at(-1).label, '回复未完成');
  assert.equal(captionLines(recover('active', [prefix]), false).at(-1).label, '部分回复');
  const stream = advance(recover('active', [], user.turnId), '9', { type: 'text-delta', delta: '片段' });
  assert.equal(captionLines(stream, false).at(-1).label, '回复中');
  const stopped = advance(stream, '10', { type: 'turn-interrupted', reason: 'user_cancel' });
  assert.deepEqual(
    captionLines(stopped, false).map((row) => [row.role, row.label]),
    [
      ['user', ''],
      ['assistant', '回复已中断'],
    ],
  );
});

test('only the exact playing reply gets reading focus and history remains independent', () => {
  const view = recover('completed', [completed]);
  const idle = captionLines(view, false);
  for (const playback of [{ messageId: 'reply' }, { turnId: 'current' }]) {
    const focused = captionLines(view, false, playback);
    assert.deepEqual(focused, [{ ...idle.at(-1), reading: true }]);
    assert.deepEqual(captionLines(view, true, playback), captionLines(view, true));
  }
  assert.deepEqual(captionLines(view, false, { messageId: 'other', turnId: 'current' }), idle);
  assert.deepEqual(captionLines(view, false, {}), idle);
  const live = advance(recover('active', [], 'current'), '9', { type: 'text-delta', delta: '未完' });
  assert.deepEqual(captionLines(live, true, { turnId: 'previous' }), captionLines(live, true));
});

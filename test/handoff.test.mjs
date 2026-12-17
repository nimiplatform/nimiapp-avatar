import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Companion } from '../src/session.ts';
import { Stage } from '../src/stage.ts';

const turn = () => new Promise((resolve) => setImmediate(resolve));

function subscription() {
  const stopped = Promise.withResolvers();
  return {
    async *[Symbol.asyncIterator]() {
      await stopped.promise;
    },
    cancel: async () => stopped.resolve(),
  };
}

function receiverTest(t, onRelease, work = { format: 'self', hasMotion: false }) {
  const lifetime = new AbortController();
  const actions = [];
  const successor = Promise.withResolvers();
  let displayId = 'd1';
  let quiet = false;
  const current = (state) => ({
    agentHandle: 'partner',
    conversationAnchorId: 'home',
    displayName: 'Test',
    displayId,
    state,
    revision: '5',
    ...work,
    quiet,
    canPlay: !quiet,
    autoplay: true,
    voiceId: '',
  });
  const receiver = {
    request: async (input) => {
      actions.push(input);
      quiet = input.quiet;
    },
    receive: async (input) => {
      actions.push(input);
      if (input.action === 'read') return { ...current('prepare'), total: 2, data: Uint8Array.of(7, 9) };
      if (input.action === 'release') {
        onRelease?.();
        return current('released');
      }
      if (input.action === 'poll' && input.displayId !== displayId) return current('prepare');
      return current('active');
    },
    snapshot: async () => ({ sequence: '8' }),
    subscribe: async () => subscription(),
  };
  const scope = {
    signal: lifetime.signal,
    client: {
      embodiment: receiver,
      conversation: {
        open: async () => ({ conversationAnchorId: 'home' }),
        snapshot: async () => ({
          conversationAnchorId: 'home',
          throughSequence: '8',
          messages: [],
          turns: [],
          voices: [],
          actions: [],
          state: { textTurnId: null },
        }),
        subscribe: async () => subscription(),
      },
      agents: {
        listReferences: async () => [
          { agentHandle: 'partner', agentBinding: 'agent_binding_' + 'x'.repeat(43) },
        ],
      },
      storage: { readJson: async () => ({ value: { version: 1, draft: '', submission: null } }) },
    },
  };
  let state;
  const companion = new Companion({}, (view) => {
    state = view;
  });
  globalThis.window = { avatarWindow: { control: (action) => actions.push({ action }) } };
  t.after(async () => {
    await companion.dispose();
    delete globalThis.window;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stage = () => ({
    actor: { notices: [], setEmotion() {}, setPosture() {} },
    dispose: t.mock.fn(),
    mount: t.mock.fn(),
    pause: t.mock.fn(),
    resume: t.mock.fn(),
  });
  const first = stage();
  const next = stage();
  const prepare = t.mock.method(Stage, 'prepare', async () =>
    displayId === 'd1' ? first : successor.promise,
  );
  companion.connect(scope);
  return {
    actions,
    companion,
    first,
    next,
    prepare,
    successor,
    lifetime,
    state: () => state,
    poll: async () => {
      t.mock.timers.tick(500);
      await turn();
    },
    switch: () => {
      displayId = 'd2';
    },
  };
}

test('same partner recall prepares new work before releasing the old display and marking visible', async (t) => {
  const r = receiverTest(t);
  await turn();
  assert.equal(r.state().display.displayId, 'd1');
  r.switch();
  await r.poll();
  assert.equal(r.first.dispose.mock.callCount(), 0);
  assert.equal(r.state().display.displayId, 'd1');
  r.successor.resolve(r.next);
  await turn();
  assert.equal(r.state().display.displayId, 'd2');
  assert.equal(r.first.dispose.mock.callCount(), 1);
  assert.equal(r.next.mount.mock.callCount(), 1);
  assert.deepEqual(r.actions.slice(-4), [
    { action: 'activate', displayId: 'd2' },
    { action: 'release', displayId: 'd1' },
    { action: 'recall' },
    { action: 'visible', displayId: 'd2' },
  ]);
});

test('a failed preparation leaves the previous display intact', async (t) => {
  const r = receiverTest(t);
  await turn();
  r.switch();
  await r.poll();
  r.successor.reject(new Error('broken model'));
  await turn();
  assert.equal(r.state().display.displayId, 'd1');
  assert.equal(r.first.dispose.mock.callCount(), 0);
  assert.equal(r.state().error, 'broken model');
  assert.deepEqual(r.actions.at(-1), { action: 'reject', displayId: 'd2' });
});

test('hide and local mute never reset partner quiet or start capture on return', async (t) => {
  const r = receiverTest(t);
  await turn();
  await r.companion.quiet(true);
  await r.poll();
  assert.equal(r.state().display.quiet, true);
  await r.companion.mute(true);
  r.companion.visible(false);
  await turn();
  assert.equal(r.first.pause.mock.callCount(), 1);
  assert.equal(r.state().visible, false);
  r.companion.visible(true);
  await r.companion.mute(false);
  await r.poll();
  assert.equal(r.state().recording, 'idle');
  assert.equal(r.first.resume.mock.callCount(), 1);
  assert.equal(r.state().display.quiet, true);
  assert.deepEqual(
    r.actions.filter((row) => row.action === 'quiet'),
    [{ action: 'quiet', agentHandle: 'partner', quiet: true }],
  );
  assert.equal(r.actions.filter((row) => row.action === 'hidden').length, 1);
});

test('a revoked session retires its current surface and abandons a pending preparation', async (t) => {
  const r = receiverTest(t);
  await turn();
  r.switch();
  await r.poll();
  r.lifetime.abort();
  r.successor.resolve(r.next);
  await turn();
  assert.equal(r.first.dispose.mock.callCount(), 1);
  assert.equal(r.next.dispose.mock.callCount(), 1);
  assert.equal(r.next.mount.mock.callCount(), 0);
  assert.equal(r.state().display, undefined);
  assert.equal(r.state().chat.projection, undefined);
  assert.equal(
    r.actions.some((row) => row.displayId === 'd2' && row.action === 'activate'),
    false,
  );
});

test('an uncertain old stop is not reported as automatic playback', async (t) => {
  const r = receiverTest(t, () => {
    throw new Error('Lost release');
  });
  await turn();
  r.switch();
  await r.poll();
  r.successor.resolve(r.next);
  await turn();
  assert.equal(r.state().display.displayId, 'd2');
  assert.match(r.state().error, /未确认/);
  assert.equal(r.state().playing, false);
  r.lifetime.abort();
});

test('receiving a GLB consumes only the approved body and activates its embedded work', async (t) => {
  const r = receiverTest(t, undefined, { format: 'glb', hasMotion: false });
  await turn();
  assert.equal(r.state().display.format, 'glb');
  assert.deepEqual(
    r.actions.filter((input) => input.action === 'read'),
    [{ action: 'read', displayId: 'd1', material: 'body', offset: 0 }],
  );
  assert.deepEqual(r.prepare.mock.calls[0].arguments, [
    { format: 'glb', body: Uint8Array.of(7, 9).buffer, motion: undefined },
  ]);
});

test('reject a mixed GLB and VRMA handoff without reading or activating materials', async (t) => {
  const r = receiverTest(t, undefined, { format: 'glb', hasMotion: true });
  await turn();
  assert.equal(r.state().display, undefined);
  assert.deepEqual(r.actions, [{ action: 'poll' }, { action: 'reject', displayId: 'd1' }]);
});

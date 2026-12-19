import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asNimiError, createNimiError } from '@nimiplatform/sdk/types';
import { VoiceInput } from '../src/capture.ts';
import { Companion } from '../src/session.ts';
import { captionLines, latestReadableId } from '../src/captions.ts';
import { callStatus, speechAction } from '../src/call.ts';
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
      return { quiet };
    },
    receive: async (input) => {
      actions.push(input);
      if (input.action === 'read') return { ...current('prepare'), total: 2, data: Uint8Array.of(7, 9) };
      if (input.action === 'release') {
        onRelease?.();
        return { ...current('released'), displayId: input.displayId };
      }
      if (input.action === 'poll' && input.displayId !== displayId) return current('prepare');
      if (input.action === 'muted' || input.action === 'hidden')
        return { ...current('active'), canPlay: false };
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
      storage: {
        readJson: async () => ({ value: { version: 1, draft: '', submission: null } }),
        writeJson: async (_, value) => ({ value }),
      },
    },
  };
  let state;
  const callStates = [];
  const companion = new Companion({}, (view) => {
    state = view;
    if (view.call) callStates.push(view.call);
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
    client: scope.client,
    callStates,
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

test('local playback shows the accepted motion and keeps that take if the next file fails', async (t) => {
  let view;
  const companion = new Companion({}, (next) => {
    view = next;
  });
  t.after(() => companion.dispose());
  const body = new File(['test body'], 'Harbor.vrm');
  const stage = () => ({
    actor: { notices: [], vrm: { meta: { metaVersion: '1' } } },
    mount() {},
    dispose: t.mock.fn(),
  });
  t.mock.method(Stage, 'prepare', async ({ motion }) => {
    if (motion && new TextDecoder().decode(motion) === 'unrelated') throw new Error('动作与当前角色不匹配');
    return stage();
  });
  await companion.preview([body]);
  assert.equal(view.preview.name, body.name);
  assert.equal(view.preview.motion, undefined);
  await companion.preview([view.preview.vrm, new File(['slow'], 'slow.vrma')]);
  const original = companion.stage;
  await companion.preview([view.preview.vrm, new File(['unrelated'], 'other.vrma')]);
  assert.match(view.error, /不匹配/);
  assert.equal(view.preview.motion, 'slow.vrma');
  assert.equal(companion.stage, original);
  assert.equal(original.dispose.mock.callCount(), 0);
  await companion.preview([view.preview.vrm, new File(['fast'], 'fast.vrma')]);
  assert.equal(original.dispose.mock.callCount(), 1);
  assert.equal(view.error, '');
  assert.equal(view.preview.motion, 'fast.vrma');
  assert.equal(view.preview.vrm, body);
  assert.equal(view.display, undefined);
  await companion.stop();
  assert.equal(view.preview, undefined);
});

test('only an external release for the current display offers to dismiss the idle window', async (t) => {
  const r = receiverTest(t);
  await turn();
  const current = r.state();
  const released = t.mock.fn();
  r.companion.onReleased = released;
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) =>
    input.action === 'poll' ? { state: 'released', displayId: input.displayId } : receive(input);
  await r.poll();
  assert.equal(released.mock.callCount(), 1);
  assert.equal(released.mock.calls[0].arguments[0], current);
  assert.equal(r.state().display, undefined);
  assert.deepEqual(r.actions.at(-1), { action: 'release', displayId: 'd1' });
  await r.poll();
  assert.equal(released.mock.callCount(), 1);
});

for (const reason of ['different grant', 'idle', 'stop', 'disconnected']) {
  test('keep the picker after ' + reason, async (t) => {
    const r = receiverTest(t);
    await turn();
    r.companion.onReleased = t.mock.fn();
    if (reason === 'stop') await r.companion.stop();
    else if (reason === 'disconnected') r.lifetime.abort();
    else {
      const receive = r.client.embodiment.receive;
      r.client.embodiment.receive = async (input) =>
        input.action === 'poll'
          ? { state: reason === 'idle' ? 'idle' : 'released', displayId: 'other' }
          : receive(input);
      await r.poll();
    }
    assert.equal(r.companion.onReleased.mock.callCount(), 0);
    assert.equal(r.state().display, undefined);
  });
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

for (const moment of ['poll', 'load', 'activate', 'release']) {
  test('a newer hide wins during display handoff: ' + moment, async (t) => {
    const r = receiverTest(t);
    await turn();
    const gate = moment === 'load' ? r.successor : Promise.withResolvers();
    const receive = r.client.embodiment.receive;
    let gated = false;
    r.client.embodiment.receive = async (input) => {
      const result = await receive(input);
      if (input.action === moment) {
        gated = true;
        await gate.promise;
      }
      return result;
    };
    r.switch();
    if (moment !== 'load') r.successor.resolve(r.next);
    await r.poll();
    assert.equal(gated, moment !== 'load');
    if (moment !== 'poll') assert.equal(r.state().opening, 'handoff');
    const actions = r.actions.length;
    r.companion.visible(false, undefined, 1);
    await turn();
    gate.resolve(r.next);
    await turn();
    assert.equal(r.state().display.displayId, 'd2');
    assert.equal(r.next.pause.mock.callCount(), 1);
    assert.equal(r.state().visible, false);
    assert.equal(r.actions.slice(actions).some(({ action }) => action === 'recall'), false);
    assert.deepEqual(r.actions.at(-1), { action: 'hidden', displayId: 'd2' });
    r.companion.visible(true, undefined, 1);
    await turn();
    assert.equal(r.next.resume.mock.callCount(), 1);
    assert.deepEqual(r.actions.at(-1), { action: 'visible', displayId: 'd2' });
  });
}

test('a pause while already hidden supersedes an in-flight handoff', async (t) => {
  const r = receiverTest(t);
  await turn();
  r.companion.visible(false, undefined, 1);
  await turn();
  r.switch();
  await r.poll();
  assert.equal(r.state().opening, 'handoff');
  const offset = r.actions.length;
  r.companion.visible(false, undefined, 2);
  r.companion.visible(false, undefined, 2);
  r.successor.resolve(r.next);
  await turn();
  assert.equal(r.actions.slice(offset).some(({ action }) => action === 'recall'), false);
  assert.deepEqual(r.actions.at(-1), { action: 'hidden', displayId: 'd2' });
});

test('a device pause during a hidden poll clears the old recall but allows a later one', async (t) => {
  const r = receiverTest(t);
  await turn();
  r.companion.visible(false, undefined, 1);
  await turn();
  const gate = Promise.withResolvers();
  let wanted = true;
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) => {
    const result = await receive(input);
    if (input.action === 'hidden') wanted = false;
    if (input.action !== 'poll') return result;
    const recall = wanted;
    await gate.promise;
    return { ...result, recall };
  };
  const offset = r.actions.length;
  await r.poll();
  r.companion.visible(false, undefined, 2);
  r.companion.visible(false, undefined, 2);
  gate.resolve();
  await turn();
  await r.poll();
  assert.deepEqual(r.actions.slice(offset).map((a) => a.action), ['poll', 'hidden', 'poll']);
  assert.equal(r.first.resume.mock.callCount(), 0);
  wanted = true;
  const recall = t.mock.method(window.avatarWindow, 'control');
  await r.poll();
  assert.deepEqual(recall.mock.calls[0].arguments, ['recall', 2]);
  assert.equal(r.actions.at(-1).action, 'recall');
  r.companion.visible(true, undefined, 2);
  await turn();
  assert.equal(r.actions.at(-1).action, 'visible');
});

for (const recovering of [false, true]) {
  test('an unacknowledged hide supersedes recall on ' + (recovering ? 'recovery' : 'retry'), async (t) => {
    const r = receiverTest(t);
    await turn();
    let attempts = 0;
    let outage = recovering;
    const receive = r.client.embodiment.receive;
    r.client.embodiment.receive = async (input) => {
      if (input.action === 'hidden' && ++attempts === 1) throw temporaryError();
      if (input.action === 'poll' && outage) {
        outage = false;
        throw temporaryError();
      }
      return { ...(await receive(input)), recall: input.action === 'poll' && attempts === 1 };
    };
    const offset = r.actions.length;
    r.companion.visible(false, undefined, 1);
    await turn();
    if (recovering) {
      await r.poll();
      await r.poll();
    }
    await r.poll();
    await r.poll();
    assert.equal(attempts, 2);
    assert.equal(r.actions.slice(offset).some(({ action }) => action === 'recall'), false);
    assert.equal(r.state().visible, false);
  });
}

test('a new display requested after hiding can recall, but needs the native visibility reply', async (t) => {
  const r = receiverTest(t);
  await turn();
  await r.companion.mute(true);
  r.companion.visible(false, undefined, 1);
  await turn();
  const recall = t.mock.method(window.avatarWindow, 'control');
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.deepEqual(recall.mock.calls[0].arguments, ['recall', 1]);
  assert.equal(r.actions.at(-1).action, 'recall');
  assert.equal(r.state().visible, false);
  r.companion.visible(false, undefined, 1);
  await turn();
  assert.deepEqual(r.actions.at(-1), { action: 'hidden', displayId: 'd2' });
  assert.equal(r.next.resume.mock.callCount(), 0);
  r.companion.visible(true, undefined, 1);
  await turn();
  assert.deepEqual(r.actions.at(-1), { action: 'muted', displayId: 'd2' });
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

test('manual-turn admission failure explains the model change without recording or disturbing a typed draft', async (t) => {
  const r = receiverTest(t);
  await turn();
  const { client, companion, callStates } = r;
  const original = '今天去海边吗？';
  companion.chat.edit(original);
  const failure = Object.assign(Error('ai-media-option-unsupported'), {
    reasonCode: 'ai-media-option-unsupported',
  });
  const open = t.mock.fn(async () => {
    throw failure;
  });
  const subscribe = t.mock.fn();
  const appendInput = t.mock.fn();
  const close = t.mock.fn();
  const send = t.mock.fn();
  const transcribeVoice = t.mock.fn();
  client.agentRealtime = { open, subscribe, appendInput, close };
  Object.assign(client.conversation, { send, transcribeVoice });
  await companion.beginCall().catch(companion.report);
  const view = r.state();
  assert.match(view.error, /Nimi Home/);
  assert.match(view.error, /伙伴.*模型/);
  assert.match(view.error, /手动轮次/);
  assert.doesNotMatch(view.error, /ai-media-option-unsupported/);
  assert.equal(view.call, undefined);
  assert.equal(companion.call, undefined);
  assert.equal(view.recording, 'idle');
  assert.equal(view.playing, false);
  assert.equal(view.chat.text, original);
  assert.equal(view.chat.pending, null);
  assert.equal(open.mock.callCount(), 1);
  assert.equal(open.mock.calls[0].arguments[0].turnDetection, 'manual');
  assert.ok(callStates.some((state) => state.error?.message === view.error));
  assert.ok(callStates.every((state) => state.capture === 'idle'));
  for (const operation of [send, transcribeVoice, subscribe, appendInput, close])
    assert.equal(operation.mock.callCount(), 0);
  assert.deepEqual(
    r.actions.slice(-2).map((entry) => entry.action),
    ['muted', 'visible'],
  );
  companion.dismiss();
  await r.poll();
  assert.equal(r.state().error, '');
  assert.equal(r.state().chat.text, original);
  assert.equal(open.mock.callCount(), 1);
});

test('only the call open maps rate limits and clears an earlier unrelated failure', async (t) => {
  const r = receiverTest(t);
  await turn();
  r.companion.report(Error('ai-media-option-unsupported'));
  assert.equal(r.state().error, 'ai-media-option-unsupported');
  r.client.agentRealtime = {
    open: async () => {
      throw Object.assign(Error('ai-provider-rate-limited'), { reasonCode: 'ai-provider-rate-limited' });
    },
  };
  const opening = r.companion.beginCall().catch(r.companion.report);
  assert.equal(r.state().error, '');
  await opening;
  assert.match(r.state().error, /限流/);
  assert.doesNotMatch(r.state().error, /手动轮次|额度|余额|配额/);
});

// Keep the real Kit session and its negotiated framing. Only the device
// boundary and remote service are replaced in these offline tests.
function audioStream(stop, track = new EventTarget()) {
  const tracks = [Object.assign(track, { readyState: 'live', stop })];
  return Object.assign(new EventTarget(), {
    active: true,
    getAudioTracks: () => tracks,
    getTracks: () => tracks,
  });
}

function timedConversation(t) {
  const r = receiverTest(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const captureStop = t.mock.fn();
  const playbackStop = t.mock.fn();
  const playbackStart = t.mock.fn();
  const sources = [];
  const processors = [];
  const lost = new EventTarget();
  const requestedRates = [];
  const devices = {
    getUserMedia: t.mock.fn(async ({ audio }) => {
      requestedRates.push(audio.sampleRate.ideal);
      return audioStream(captureStop, requestedRates.length === 1 ? lost : new EventTarget());
    }),
  };
  const node = () => ({ connect() {}, disconnect() {} });
  navigator.mediaDevices = devices;
  globalThis.AudioContext = class {
    state = 'running';
    currentTime = 0;
    createAnalyser() {
      return { ...node(), getFloatTimeDomainData: (data) => data.fill(0.1) };
    }
    createBuffer(_channels, count, rate) {
      return { duration: count / rate, getChannelData: () => new Float32Array(count) };
    }
    createBufferSource() {
      const source = { ...node(), start: playbackStart, stop: playbackStop };
      sources.push(source);
      return source;
    }
    createMediaStreamSource() {
      return node();
    }
    createScriptProcessor() {
      const processor = node();
      processors.push(processor);
      return processor;
    }
    createGain() {
      return { ...node(), gain: {} };
    }
    async close() {
      this.state = 'closed';
    }
  };
  t.after(() => {
    delete navigator.mediaDevices;
    delete globalThis.AudioContext;
  });
  const control = {
    realtimeSessionId: 'session',
    channelId: 'voice',
    generation: '1',
    backpressure: 'normal',
    lifecycle: 'ready',
  };
  const audio = {
    codec: 'pcm-s16le',
    sampleRateHz: 24000,
    channelCount: 1,
    frameDurationMs: 20,
    maximumFrameBytes: 960,
  };
  const opened = {
    ...control,
    control,
    conversationAnchorId: 'home',
    negotiatedInputAudio: audio,
    negotiatedOutputAudio: audio,
  };
  const closed = { ack: { ok: true }, control: { ...control, lifecycle: 'closed' } };
  const realtime = {
    open: t.mock.fn(async () => opened),
    subscribe: t.mock.fn(async () => subscription()),
    appendInput: t.mock.fn(async () => ({ ack: { ok: true }, control })),
    close: t.mock.fn(async () => closed),
  };
  r.client.agentRealtime = realtime;
  return {
    ...r,
    opened,
    closed,
    captureStop,
    playbackStop,
    playbackStart,
    sources,
    processors,
    lost,
    requestedRates,
    realtime,
    devices,
    advance: async (ms) => {
      now += ms;
      t.mock.timers.tick(ms);
      await turn();
    },
  };
}

test('a ten-second limit includes waiting for the display and never opens a late call', async (t) => {
  const r = timedConversation(t);
  await turn();
  const pause = Promise.withResolvers();
  const original = r.client.embodiment.receive;
  r.client.embodiment.receive = (input) => (input.action === 'muted' ? pause.promise : original(input));
  const opening = r.companion.beginCall(10);
  await turn();
  assert.equal(r.state().remainingSeconds, 10);
  await r.advance(6400);
  assert.equal(r.state().remainingSeconds, 4);
  await r.advance(3599);
  assert.equal(r.state().remainingSeconds, 1);
  await r.advance(1);
  pause.resolve({ ...r.state().display, canPlay: false });
  await opening;
  await turn();
  assert.equal(r.realtime.open.mock.callCount(), 0);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 0);
  assert.equal(r.state().call, undefined);
});

test('the deadline claims a delayed open and closes the exact session before allowing another call', async (t) => {
  const r = timedConversation(t);
  await turn();
  const late = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  r.realtime.open.mock.mockImplementationOnce(() => late.promise);
  r.realtime.close.mock.mockImplementationOnce(() => receipt.promise);
  const opening = r.companion.beginCall(10);
  await turn();
  assert.equal(r.state().call.lifecycle, 'opening');
  await r.advance(10000);
  assert.equal(r.state().call.lifecycle, 'closing');
  assert.equal(r.state().remainingSeconds, 0);
  late.resolve(r.opened);
  await opening;
  await turn();
  assert.equal(r.realtime.subscribe.mock.callCount(), 0);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 0);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.deepEqual(r.realtime.close.mock.calls[0].arguments, [
    { agentHandle: 'partner', realtimeSessionId: 'session', generation: '1' },
  ]);
  await r.companion.beginCall();
  assert.equal(r.realtime.open.mock.callCount(), 1);
  receipt.resolve(r.closed);
  await turn();
  assert.equal(r.state().call, undefined);
  assert.equal(r.state().error, '');
  assert.equal(r.state().remainingSeconds, undefined);
});

test('timeout releases capture without submitting and preserves an unconfirmed close for explicit retry', async (t) => {
  const r = timedConversation(t);
  await turn();
  r.realtime.close.mock.mockImplementationOnce(async () => {
    throw Error('lost acknowledgement');
  });
  await r.companion.beginCall(10);
  assert.equal(r.state().call.capture, 'active');
  assert.deepEqual(r.requestedRates, [24000]);
  await r.advance(10010);
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  assert.equal(r.state().call.closeUnconfirmed, true);
  assert.match(callStatus(r.state().call, false), /仍在计费/);
  assert.equal(r.state().call.lifecycle, 'failed');
  await r.companion.beginCall();
  assert.equal(r.realtime.open.mock.callCount(), 1);
  await r.companion.closeCall();
  assert.equal(r.state().call, undefined);
  assert.deepEqual(r.realtime.close.mock.calls[1].arguments, r.realtime.close.mock.calls[0].arguments);
});

test('manual hangup cancels only that deadline and leaves the next ordinary call unlimited', async (t) => {
  const r = timedConversation(t);
  await turn();
  await r.companion.beginCall(10);
  await r.advance(2400);
  assert.equal(r.state().remainingSeconds, 8);
  await r.companion.closeCall();
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  await r.companion.beginCall();
  await r.advance(20000);
  assert.equal(r.state().remainingSeconds, undefined);
  assert.equal(r.state().call.capture, 'active');
  assert.equal(r.realtime.close.mock.callCount(), 1);
  await r.companion.call.submit();
  assert.equal(r.realtime.appendInput.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.calls[0].arguments[0].input.type, 'capture-stopped');
  await r.companion.closeCall();
  assert.equal(r.realtime.appendInput.mock.callCount(), 1);
});

test('revocation during a timed call discards capture, its timer and the old view', async (t) => {
  const r = timedConversation(t);
  await turn();
  await r.companion.beginCall(10);
  r.lifetime.abort();
  await r.advance(12500);
  assert.equal(r.state().display, undefined);
  assert.equal(r.state().call, undefined);
  assert.equal(r.state().remainingSeconds, undefined);
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
});

test('local capture and queued playback stop at the deadline before remote acknowledgement', async (t) => {
  const r = timedConversation(t);
  await turn();
  const close = Promise.withResolvers();
  const ended = Promise.withResolvers();
  r.realtime.close.mock.mockImplementationOnce(() => close.promise);
  r.realtime.subscribe.mock.mockImplementationOnce(async () => ({
    async *[Symbol.asyncIterator]() {
      yield {
        control: r.opened.control,
        event: {
          type: 'audio-frame',
          frame: new Uint8Array(960),
          format: r.opened.negotiatedOutputAudio,
          frameSequence: '1',
          outputTrackId: 'out',
          requestId: 'request',
        },
      };
      await ended.promise;
    },
    cancel: async () => ended.resolve(),
  }));
  await r.companion.beginCall(10);
  await turn();
  assert.equal(r.playbackStart.mock.callCount(), 1);
  await r.advance(10000);
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.playbackStop.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  assert.equal(r.state().call.lifecycle, 'closing');
  assert.match(callStatus(r.state().call, false, r.state().remainingSeconds), /时间已到/);
  close.resolve(r.closed);
  await turn();
  assert.equal(r.state().call, undefined);
});

test('manual device loss aborts instead of committing and leaves its reason visible', async (t) => {
  const r = timedConversation(t);
  await turn();
  await r.companion.beginCall(10);
  r.lost.dispatchEvent(new Event('ended'));
  await turn();
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(r.state().call.lifecycle, 'failed');
  assert.match(callStatus(r.state().call, false), /麦克风已断开.*未提交/);
  await r.advance(14000);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(r.state().remainingSeconds, undefined);
});

test('a delayed manual submission failure never appears on the next unlimited call', async (t) => {
  const r = timedConversation(t);
  await turn();
  const receipt = Promise.withResolvers();
  r.realtime.appendInput.mock.mockImplementationOnce(() => receipt.promise);
  await r.companion.beginCall(10);
  const submission = r.companion.call.submit().catch(r.companion.report);
  await turn();
  assert.equal(r.realtime.appendInput.mock.callCount(), 1);
  await r.advance(10000);
  await r.companion.beginCall();
  receipt.reject(new Error('old reply'));
  await submission;
  assert.equal(r.state().error, '');
  assert.equal(r.state().call.capture, 'active');
  assert.equal(r.state().remainingSeconds, undefined);
  await r.companion.closeCall();
});

test('provider unavailable before capture preserves the draft, cancels the deadline and does not retry', async (t) => {
  const r = timedConversation(t);
  await turn();
  const admission = Promise.withResolvers();
  r.realtime.open.mock.mockImplementationOnce(() => admission.promise);
  const original = '留在输入框';
  r.companion.chat.edit(original);
  const opening = r.companion.beginCall(10).catch(r.companion.report);
  await turn();
  await r.advance(4602);
  assert.equal(r.state().call.lifecycle, 'opening');
  await r.advance(3176);
  admission.reject(
    Object.assign(Error('ai-provider-unavailable'), {
      reasonCode: 'ai-provider-unavailable',
      retryable: true,
    }),
  );
  await opening;
  const view = r.state();
  assert.match(view.error, /服务暂不可用/);
  assert.match(view.error, /未开始收音/);
  assert.match(view.error, /Nimi Home.*连接.*模型/);
  assert.doesNotMatch(view.error, /手动轮次|ai-provider-unavailable|限流/);
  assert.equal(view.call, undefined);
  assert.equal(view.remainingSeconds, undefined);
  assert.ok(r.callStates.every((state) => state.capture === 'idle'));
  assert.equal(r.devices.getUserMedia.mock.callCount(), 0);
  await r.advance(12000);
  assert.equal(r.state().chat.text, original);
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.state().error, view.error);
  assert.equal(r.realtime.open.mock.callCount(), 1);
  assert.equal(r.realtime.subscribe.mock.callCount(), 0);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  assert.equal(r.realtime.close.mock.callCount(), 0);
});

const quotaHint = 'replenish_provider_balance_or_adjust_quota';
const quotaAdvice = /额度不足.*Nimi Home.*连接.*补充余额.*调整配额/;
for (const [reason, guidance, actionHint] of [
  ['ai-provider-auth-failed', /连接配置.*权限/, quotaHint],
  ['ai-provider-rate-limited', /限流.*稍后/, 'retry_later'],
  ['ai-provider-rate-limited', quotaAdvice, quotaHint],
  ['ai-model-not-found', /找不到.*模型/],
  ['ai-provider-timeout', /连接超时/],
  ['OPERATION_TIMEOUT', /连接超时/],
  ['AI_PROVIDER_AUTH_FAILED', /连接配置.*权限/],
  ['AI_PROVIDER_RATE_LIMITED', /限流.*稍后/, 'private details'],
  ['AI_PROVIDER_RATE_LIMITED', quotaAdvice, quotaHint],
  ['AI_MODEL_NOT_FOUND', /找不到.*模型/],
  ['AI_REALTIME_SESSION_CLOSED', /连接.*关闭/],
  ['timeout', /连接超时/],
  ['ai-realtime-session-closed', /连接.*关闭/],
  ['ai-realtime-session-not-found', /找不到.*通话/],
  ['local-app-access-denied', /权限/],
  ['unknown', /未能建立通话/],
]) {
  test(`opening failure ${reason} with ${actionHint ?? 'no hint'} gives safe guidance without capture or renewal`, async (t) => {
    const r = timedConversation(t);
    await turn();
    r.companion.chat.edit('留给下次');
    const send = t.mock.fn();
    r.client.conversation.send = send;
    r.realtime.open.mock.mockImplementationOnce(async () => {
      const error = Error('private upstream message insufficient_quota credit_balance_exhausted');
      if (reason !== 'unknown') Object.assign(error, { reasonCode: reason, retryable: true, actionHint });
      throw error;
    });
    await r.companion.beginCall(10).catch(r.companion.report);
    await r.advance(12000);
    const view = r.state();
    assert.match(view.error, guidance);
    if (guidance === quotaAdvice) {
      assert.doesNotMatch(view.error, /限流|稍后/);
      assert.ok(
        r.callStates.some(({ error }) => error?.reasonCode === reason && error.actionHint === quotaHint),
      );
    } else assert.doesNotMatch(view.error, /额度|余额|配额/);
    assert.match(view.error, /未开始收音/);
    assert.doesNotMatch(view.error, /private|insufficient_quota|credit_balance|replenish|手动轮次|已扣费/);
    assert.equal(view.remainingSeconds, undefined);
    assert.equal(view.chat.text, '留给下次');
    assert.equal(view.chat.pending, null);
    assert.equal(send.mock.callCount(), 0);
    assert.equal(r.devices.getUserMedia.mock.callCount(), 0);
    assert.equal(r.realtime.open.mock.callCount(), 1);
    assert.equal(r.realtime.appendInput.mock.callCount(), 0);
    assert.equal(r.realtime.subscribe.mock.callCount(), 0);
    assert.ok(r.callStates.every((state) => !state.error?.message.includes('private')));
  });
}

test('timeout while closing reports unconfirmed closure without leaking details or claiming capture never began', async (t) => {
  const r = timedConversation(t);
  await turn();
  await r.companion.beginCall();
  r.realtime.close.mock.mockImplementationOnce(async () => {
    throw Object.assign(Error('private upstream message'), { reasonCode: 'ai-provider-timeout' });
  });
  await r.companion.closeCall().catch(r.companion.report);
  const view = r.state();
  assert.equal(view.call.closeUnconfirmed, true);
  assert.match(view.error, /关闭.*超时/);
  assert.doesNotMatch(view.error, /private|未开始收音/);
  assert.match(callStatus(view.call, false), /仍在计费/);
  await r.companion.closeCall();
});

test('timed hangup never finalizes conversation text or reads the preceding reply', async (t) => {
  const r = timedConversation(t);
  const pending = Promise.withResolvers();
  const interrupt = Promise.withResolvers();
  const done = Promise.withResolvers();
  const anchor = { conversationAnchorId: 'home' };
  const previous = {
    turnId: 'earlier',
    messageId: 'accepted',
    role: 'assistant',
    partial: false,
    parts: [{ kind: 'text', text: '相同的文字' }],
  };
  const input = { ...previous, turnId: 'now', messageId: 'input', role: 'user' };
  const prefix = { ...previous, turnId: 'now', messageId: 'prefix', partial: true };
  let snapshot = {
    ...anchor,
    throughSequence: '1',
    state: { textTurnId: null },
    actions: [],
    voices: [],
    turns: [{ turnId: 'earlier', status: 'completed' }],
    messages: [previous],
  };
  const base = { ...anchor, turnId: 'now' };
  Object.assign(r.client.conversation, {
    renderVoice: t.mock.fn(),
    snapshot: async () => snapshot,
    subscribe: async () => ({
      async *[Symbol.asyncIterator]() {
        await pending.promise;
        yield { ...base, sequence: '2', type: 'turn-started' };
        yield { ...base, sequence: '3', type: 'message-committed', message: input };
        yield { ...anchor, sequence: '4', type: 'state-changed', state: { textTurnId: 'now' } };
        yield { ...base, sequence: '5', type: 'message-committed', message: prefix };
        await interrupt.promise;
        yield { ...base, sequence: '6', type: 'turn-interrupted', reason: 'user_cancel' };
        await done.promise;
      },
      cancel: async () => done.resolve(),
    }),
  });
  await turn();
  const projection = () => r.state().chat.projection;
  const latest = () => captionLines(projection(), false);
  r.companion.chat.edit('不发送的草稿');
  assert.equal(latestReadableId(projection()), previous.messageId);
  await r.companion.beginCall(10);
  await r.companion.call.submit();
  pending.resolve();
  await turn();
  await r.advance(10000);
  assert.equal(r.state().call, undefined);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(latest().at(-1).label, '回复中');
  assert.equal(latestReadableId(projection()), undefined);
  snapshot = {
    ...snapshot,
    throughSequence: '7',
    messages: [previous, input, prefix],
    turns: [...snapshot.turns, { turnId: 'now', status: 'interrupted', terminalReason: 'user_cancel' }],
  };
  interrupt.resolve();
  await turn();
  assert.equal(projection().throughSequence, '7');
  assert.deepEqual(
    latest().map(({ key, label }) => [key, label]),
    [
      ['input', ''],
      ['prefix', '回复已中断'],
    ],
  );
  assert.deepEqual(
    captionLines(projection(), true).map(({ text }) => text),
    Array(3).fill('相同的文字'),
  );
  assert.equal(latestReadableId(projection()), undefined);
  await r.companion.read('accepted');
  await r.companion.read('prefix');
  assert.equal(r.client.conversation.renderVoice.mock.callCount(), 0);
  await r.companion.refresh();
  assert.equal(latest().at(-1).label, '回复已中断');
  assert.equal(r.state().chat.text, '不发送的草稿');
  assert.equal(r.state().chat.pending, null);
});

// Use Kit's actual controller, browser framing and subscription. Replace only
// the OS device and the remote endpoint at the public boundary.
function voiceConversation(t) {
  const r = timedConversation(t);
  const { control, negotiatedOutputAudio } = r.opened;
  const accepted = { ack: { ok: true, reasonCode: '', actionHint: '' }, control };
  let events;
  const stream = new ReadableStream({
    start(controller) {
      events = controller;
    },
  });
  r.realtime.subscribe.mock.mockImplementationOnce(async () => ({
    [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
    cancel: async () => events.close(),
  }));
  r.realtime.interruptOutput = t.mock.fn(async () => accepted);
  const emit = async (...batch) => {
    for (const event of batch) events.enqueue({ control, event });
    await turn();
  };
  const track = (id, lifecycle) => ({
    type: 'output-track',
    outputTrackId: id,
    requestId: 'request-' + id,
    lifecycle,
    reasonCode: '',
  });
  const frame = (id, sequence = '1') => ({
    type: 'audio-frame',
    outputTrackId: id,
    requestId: 'request-' + id,
    frameSequence: sequence,
    format: negotiatedOutputAudio,
    frame: new Uint8Array(960),
  });
  const text = (id, content, final = false) => ({
    type: 'text-output',
    outputTrackId: id,
    requestId: 'request-' + id,
    text: content,
    final,
  });
  const status = () => callStatus(r.state().call, r.state().playing, r.state().remainingSeconds);
  const action = () => speechAction(r.state().call);
  const speakFrame = async () => {
    const samples = new Float32Array(480).fill(0.25);
    r.processors
      .at(-1)
      .onaudioprocess({ inputBuffer: { numberOfChannels: 1, length: 480, getChannelData: () => samples } });
    await turn();
  };
  return { ...r, accepted, events, emit, track, text, frame, status, action, speakFrame };
}

test('45 seconds includes connection, submits exactly once, drains PCM and admits an explicit second round', async (t) => {
  const r = voiceConversation(t);
  await turn();
  const connecting = Promise.withResolvers();
  r.realtime.open.mock.mockImplementationOnce(() => connecting.promise);
  const opening = r.companion.beginCall(45);
  await turn();
  await r.advance(4200);
  assert.equal(r.state().remainingSeconds, 41);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 0);
  assert.match(r.status(), /连接/);
  connecting.resolve(r.opened);
  await opening;
  const call = r.companion.call;
  assert.match(r.status(), /正在收音/);
  assert.equal(r.action(), 'submit');
  await r.speakFrame();
  const first = r.realtime.appendInput.mock.calls[0].arguments[0].input;
  assert.equal(first.type, 'audio-frame');
  assert.equal(first.frame.byteLength, 960);
  assert.equal(first.frameSequence, '1');
  const receipt = Promise.withResolvers();
  r.realtime.appendInput.mock.mockImplementationOnce(() => receipt.promise);
  const submission = call.submit();
  assert.match(r.status(), /正在提交/);
  await turn();
  assert.equal(r.state().call.capture, 'stopped');
  assert.equal(r.action(), undefined);
  await call.submit();
  await call.startSpeaking();
  assert.equal(r.realtime.appendInput.mock.callCount(), 2);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
  receipt.resolve(r.accepted);
  await submission;
  assert.match(r.status(), /已提交.*等待/);
  await call.startSpeaking();
  assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
  await r.emit({
    type: 'transcript',
    inputTrackId: first.inputTrackId,
    utteranceId: first.utteranceId,
    text: '第一轮',
    final: true,
  });
  assert.deepEqual(r.state().call.caption, { role: 'user', text: '第一轮' });
  await r.emit(r.track('one', 'active'));
  assert.match(r.status(), /正在回复/);
  assert.equal(r.state().playing, false);
  await r.emit(r.text('one', '这'), r.text('one', '里'), r.frame('one'), r.frame('one', '2'));
  assert.match(r.status(), /正在播放/);
  assert.equal(r.state().call.caption.text, '这里');
  const mouth = r.first.mount.mock.calls[0].arguments[1];
  assert.ok(mouth() > 0);
  await r.emit(r.track('one', 'completed'), { type: 'terminal', reasonCode: 'ACTION_EXECUTED' });
  assert.equal(r.action(), undefined);
  assert.match(r.status(), /已生成.*本机仍在播放/);
  await call.startSpeaking();
  r.sources[0].onended();
  await turn();
  assert.ok(mouth() > 0);
  assert.equal(r.action(), undefined);
  r.sources[1].onended();
  await turn();
  assert.equal(mouth(), undefined);
  assert.equal(r.state().playing, false);
  assert.equal(r.action(), 'start');
  assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
  await Promise.all([call.startSpeaking(), call.startSpeaking()]);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 2);
  assert.equal(r.state().call?.caption, undefined);
  assert.equal(r.action(), 'submit');
  await r.emit(r.text('one', '迟到的字幕'), {
    type: 'transcript',
    inputTrackId: first.inputTrackId,
    utteranceId: first.utteranceId,
    text: '旧转写',
    final: true,
  });
  assert.equal(r.state().call?.caption, undefined);
  await r.speakFrame();
  const second = r.realtime.appendInput.mock.calls[2].arguments[0].input;
  assert.notEqual(first.utteranceId, second.utteranceId);
  assert.notEqual(first.inputTrackId, second.inputTrackId);
  assert.equal(second.frameSequence, '1');
  await call.submit();
  assert.equal(r.realtime.appendInput.mock.callCount(), 4);
  assert.equal(r.realtime.open.mock.callCount(), 1);
  await r.emit(r.track('two', 'active'), r.text('two', '第二次', true), r.frame('two'));
  assert.equal(r.state().call.caption.text, '第二次');
  assert.ok(mouth() > 0);
  await r.advance(40799);
  assert.equal(r.state().remainingSeconds, 1);
  await r.advance(1);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(r.playbackStop.mock.callCount(), 1);
  assert.equal(mouth(), undefined);
  assert.equal(r.state().call, undefined);
  assert.equal(r.state().call?.caption, undefined);
  await call.startSpeaking();
  assert.equal(r.devices.getUserMedia.mock.callCount(), 2);
});

test('typed interrupt targets only the current track and permits another round even without terminal events', async (t) => {
  const r = voiceConversation(t);
  await turn();
  await r.companion.beginCall(45);
  const call = r.companion.call;
  await call.submit();
  await r.emit(r.track('one', 'active'), r.text('one', '未完'), r.frame('one'));
  const reply = Promise.withResolvers();
  r.realtime.interruptOutput.mock.mockImplementationOnce(() => reply.promise);
  const stopping = call.interrupt('one');
  await turn();
  assert.match(r.status(), /正在打断/);
  assert.equal(r.state().playing, false);
  await call.startSpeaking();
  await call.interrupt('one');
  assert.equal(r.realtime.interruptOutput.mock.callCount(), 1);
  assert.deepEqual(r.realtime.interruptOutput.mock.calls[0].arguments[0], {
    agentHandle: 'partner',
    realtimeSessionId: 'session',
    generation: '1',
    outputTrackId: 'one',
    interruptAgentTurn: true,
  });
  reply.resolve(r.accepted);
  await stopping;
  assert.match(r.status(), /已打断/);
  assert.equal(r.action(), 'start');
  await call.startSpeaking();
  await call.submit();
  await r.emit(r.track('one', 'interrupted'));
  assert.equal(r.action(), undefined);
  await r.emit(r.track('two', 'active'), r.frame('two'));
  await call.interrupt('one');
  assert.equal(r.state().playing, true);
  assert.equal(r.realtime.interruptOutput.mock.callCount(), 1);
  await r.emit(r.track('two', 'completed'), { type: 'terminal', reasonCode: 'ACTION_EXECUTED' });
  await call.interrupt('two');
  assert.match(r.status(), /已停止播放/);
  assert.equal(r.realtime.interruptOutput.mock.callCount(), 1);
  assert.equal(r.state().playing, false);
  assert.equal(r.action(), 'start');
  r.realtime.close.mock.mockImplementationOnce(async () => {
    throw Error('unconfirmed');
  });
  await assert.rejects(r.companion.closeCall(), /确认通话已结束/);
  assert.equal(r.state().call.closeUnconfirmed, true);
  await r.companion.closeCall();
  assert.deepEqual(r.realtime.close.mock.calls[0].arguments, r.realtime.close.mock.calls[1].arguments);
});

for (const operation of ['submit', 'interrupt']) {
  for (const failure of ['rejected', 'unknown']) {
    test(`${operation} ${failure} never pretends to succeed or starts another capture`, async (t) => {
      const r = voiceConversation(t);
      await turn();
      await r.companion.beginCall(45);
      const call = r.companion.call;
      const remote = operation === 'submit' ? r.realtime.appendInput : r.realtime.interruptOutput;
      if (operation === 'interrupt') {
        await call.submit();
        await r.emit(r.track('one', 'active'), r.frame('one'));
      }
      remote.mock.mockImplementationOnce(async () => {
        if (failure === 'unknown') throw Error('private');
        return {
          ...r.accepted,
          ack: { ok: false, reasonCode: 'RUNTIME_NOT_READY', actionHint: 'private' },
        };
      });
      if (operation === 'submit') await call.submit();
      else await call.interrupt('one');
      assert.match(r.status(), failure === 'unknown' ? /未.*确认/ : /未被接收|被拒绝/);
      assert.doesNotMatch(r.status(), /已打断|已提交|private|可以继续/);
      assert.equal(r.action(), undefined);
      await call.startSpeaking();
      await call.submit();
      assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
      assert.equal(remote.mock.callCount(), 1);
      await r.companion.closeCall();
    });
  }
}

for (const [name, issue] of [
  ['NotAllowedError', /麦克风权限/],
  ['NotFoundError', /无法使用麦克风/],
]) {
  test(`microphone ${name} closes the newly opened call without submitting`, async (t) => {
    const r = timedConversation(t);
    await turn();
    r.companion.chat.edit('保留');
    r.devices.getUserMedia.mock.mockImplementationOnce(async () => {
      throw new DOMException('private', name);
    });
    await r.companion.beginCall(45).catch(r.companion.report);
    assert.match(r.state().error, issue);
    assert.equal(r.realtime.close.mock.callCount(), 1);
    assert.equal(r.realtime.appendInput.mock.callCount(), 0);
    assert.equal(r.state().call, undefined);
    assert.equal(r.state().chat.text, '保留');
    await r.advance(47000);
    assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
  });
}

test('hiding during permission request closes the call and releases late capture on recall', async (t) => {
  const r = timedConversation(t);
  await turn();
  const grant = Promise.withResolvers();
  r.devices.getUserMedia.mock.mockImplementationOnce(() => grant.promise);
  const opening = r.companion.beginCall(45);
  await turn();
  assert.equal(r.state().call.capture, 'requesting');
  r.companion.visible(false);
  await turn();
  assert.equal(r.state().call, undefined);
  r.companion.visible(true);
  await turn();
  grant.resolve(audioStream(r.captureStop));
  await opening;
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(r.state().call, undefined);
  assert.equal(r.state().remainingSeconds, undefined);
});

test('terminal closed is not a new turn even for ACTION_EXECUTED', async (t) => {
  const r = voiceConversation(t);
  await turn();
  await r.companion.beginCall(45);
  const call = r.companion.call;
  await call.submit();
  r.events.enqueue({
    control: r.closed.control,
    event: { type: 'terminal', reasonCode: 'ACTION_EXECUTED' },
  });
  await turn();
  assert.match(r.status(), /已结束/);
  assert.equal(r.action(), undefined);
  await call.startSpeaking();
  await call.submit();
  assert.equal(r.devices.getUserMedia.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 1);
  assert.equal(r.state().remainingSeconds, undefined);
});

test('hiding the window discards a later utterance without resubmission', async (t) => {
  const r = voiceConversation(t);
  await turn();
  await r.companion.beginCall(45);
  const call = r.companion.call;
  await call.submit();
  await r.emit({ type: 'terminal', reasonCode: 'ACTION_EXECUTED' });
  await call.startSpeaking();
  r.companion.visible(false);
  await turn();
  assert.equal(r.captureStop.mock.callCount(), 2);
  assert.equal(r.realtime.appendInput.mock.callCount(), 1);
  assert.equal(r.state().call, undefined);
  r.companion.visible(true);
  await r.advance(46000);
  assert.equal(r.realtime.open.mock.callCount(), 1);
  assert.equal(r.devices.getUserMedia.mock.callCount(), 2);
  assert.equal(r.realtime.close.mock.callCount(), 1);
});

test('one voice reply keeps ordered paragraphs across tracks and only a matching final replaces its draft', async (t) => {
  const r = voiceConversation(t);
  await turn();
  await r.companion.beginCall(45);
  const call = r.companion.call;
  await call.submit();
  const part = (event) => ({ ...event, requestId: 'reply-1' });
  const caption = () => r.state().call.caption;
  await r.emit(
    part(r.track('a', 'active')),
    part(r.frame('a')),
    part(r.text('a', '开始')),
    part(r.text('a', '准备')),
  );
  assert.deepEqual(caption(), { role: 'assistant', text: '开始准备' });
  assert.match(r.status(), /正在播放.*先于声音/);
  await r.emit(
    part(r.track('b', 'active')),
    part(r.text('b', '然后继续')),
    part(r.text('a', '第一段。', true)),
  );
  assert.equal(caption().text, '第一段。\n\n然后继续');
  await r.emit(
    part(r.text('a', '迟到的增量')),
    r.text('b', '其他请求的结尾', true),
    part(r.text('b', '第二段。', true)),
  );
  assert.equal(caption().text, '第一段。\n\n第二段。');
  await r.emit(part(r.track('a', 'completed')), part(r.track('b', 'completed')), {
    type: 'terminal',
    reasonCode: 'ACTION_EXECUTED',
  });
  assert.match(r.status(), /已生成.*本机仍在播放/);
  await r.emit(part(r.text('a', '轨结束后的迟到文字', true)));
  assert.equal(caption().text, '第一段。\n\n第二段。');
  assert.equal(r.action(), undefined);
  await call.interrupt('a');
  assert.match(r.status(), /已停止播放/);
  assert.equal(caption().text, '第一段。\n\n第二段。');
  await call.startSpeaking();
  assert.equal(caption(), undefined);
  await call.submit();
  await r.emit(
    part(r.text('unknown', '上一轮的迟到轨', true)),
    r.track('c', 'active'),
    r.text('c', '新回复', true),
  );
  assert.equal(caption().text, '新回复');
});

test('late text and terminal while interrupt is pending cannot reopen or complete an interrupted reply', async (t) => {
  const r = voiceConversation(t);
  await turn();
  await r.companion.beginCall(45);
  const call = r.companion.call;
  await call.submit();
  await r.emit(r.track('a', 'active'), r.text('a', '中断前的片段'), r.frame('a'));
  const ack = Promise.withResolvers();
  r.realtime.interruptOutput.mock.mockImplementationOnce(() => ack.promise);
  const stop = call.interrupt('a');
  await r.emit(r.text('a', '迟到的全文', true), r.track('a', 'interrupted'), {
    type: 'terminal',
    reasonCode: 'ACTION_EXECUTED',
  });
  assert.match(r.status(), /正在打断/);
  assert.equal(r.action(), undefined);
  assert.equal(r.state().call.caption.text, '中断前的片段');
  ack.resolve(r.accepted);
  await stop;
  await r.emit(r.text('a', '迟到的全文', true));
  assert.equal(r.state().call.caption.text, '中断前的片段');
  assert.match(r.status(), /已打断/);
  await call.startSpeaking();
  assert.equal(r.state().call.caption, undefined);
});

function slowDraft(t, setup = receiverTest) {
  const r = setup(t);
  let record = { version: 1, draft: '', submission: null };
  const first = Promise.withResolvers();
  const writes = [];
  r.client.storage.readJson = async () => ({ value: structuredClone(record) });
  r.client.storage.writeJson = async (path, value) => {
    writes.push({ path, value });
    if (writes.length === 1) await first.promise;
    record = structuredClone(value);
    return { value };
  };
  return { ...r, writes, gate: first, saved: () => record };
}

test('ordinary release stops immediately and lets the current private draft finish saving', async (t) => {
  const r = slowDraft(t);
  await turn();
  const chat = r.companion.chat;
  chat.edit('initial');
  chat.edit('latest');
  await r.companion.stop();
  assert.equal(r.state().display, undefined);
  assert.equal(r.first.dispose.mock.callCount(), 1);
  assert.equal(r.writes.length, 1);
  chat.edit('stale callback');
  r.gate.resolve();
  await turn();
  assert.equal(r.saved().draft, 'latest');
  assert.equal(r.writes.length, 2);
  assert.equal(r.writes[0].path, r.writes[1].path);
});

test('a quick recall waits only for the original binding before loading the draft', async (t) => {
  const r = slowDraft(t);
  await turn();
  r.companion.chat.edit('initial');
  r.companion.chat.edit('newest text');
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().display.displayId, 'd2');
  assert.equal(r.next.mount.mock.callCount(), 1);
  r.gate.resolve();
  await turn();
  assert.equal(r.state().chat.text, 'newest text');
  assert.equal(r.state().chat.pending, null);
});

for (const pending of [false, true]) {
  test('a quick recall protects the unread draft' + (pending ? ' and receipt' : ''), async (t) => {
    const r = receiverTest(t);
    await turn();
    const submission = pending
      ? { requestId: 'original', conversationAnchorId: 'home', text: '已经发送', artifactIds: [] }
      : null;
    const saved = { version: 1, draft: '上次的草稿', submission };
    const gate = Promise.withResolvers();
    r.client.storage.readJson = () => gate.promise;
    const write = (r.client.storage.writeJson = t.mock.fn());
    const send = (r.client.conversation.send = t.mock.fn());
    r.switch();
    r.successor.resolve(r.next);
    await r.poll();
    const { chat, opening, display } = r.state();
    assert.equal(display.displayId, 'd2');
    assert.equal(opening, undefined);
    assert.ok(chat.projection);
    r.companion.chat.edit('未恢复时的输入');
    gate.resolve({ value: saved });
    await turn();
    assert.equal(chat.status, 'loading');
    assert.equal(r.state().chat.status, 'ready');
    assert.equal(r.state().chat.text, saved.draft);
    assert.deepEqual(r.state().chat.pending, submission);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(send.mock.callCount(), 0);
  });
}

test('a restored draft waits for its public snapshot and stays editable after a write failure', async (t) => {
  const r = receiverTest(t);
  const { conversation, storage } = r.client;
  const snapshot = conversation.snapshot;
  const gate = Promise.withResolvers();
  conversation.snapshot = () => gate.promise;
  storage.readJson = async () => ({ value: { version: 1, draft: '你好', submission: null } });
  storage.writeJson = async () => {
    throw Error('disk full');
  };
  await turn();
  const { chat } = r.state();
  gate.resolve(await snapshot());
  await turn();
  assert.equal(chat.status, 'loading');
  assert.equal(chat.text, '你好');
  assert.equal(r.state().chat.status, 'ready');
  r.companion.chat.edit('你好，');
  await turn();
  assert.equal(r.state().chat.unsaved, true);
  assert.equal(r.state().chat.status, 'ready');
  r.companion.chat.edit('你好，今天');
  assert.equal(r.state().chat.text, '你好，今天');
});

test('a failed private read keeps input closed until the author retries', async (t) => {
  const r = receiverTest(t);
  const read = t.mock.fn(async () => {
    throw Error('local storage unavailable');
  });
  r.client.storage.readJson = read;
  await turn();
  const chat = r.companion.chat;
  assert.equal(r.state().chat.unsaved, true);
  assert.equal(r.state().chat.status, 'loading');
  await assert.rejects(chat.send('新问题'), /尚未准备/);
  assert.equal(read.mock.callCount(), 1);
  read.mock.mockImplementation(() => ({ value: { version: 1, draft: '晚安', submission: null } }));
  await chat.refresh();
  assert.equal(r.state().chat.status, 'ready');
  assert.equal(r.state().chat.text, '晚安');
  assert.equal(r.state().chat.unsaved, false);
  chat.edit('晚安！');
  assert.equal(r.state().chat.text, '晚安！');
});

for (const operation of ['open', 'listReferences']) {
  test('a failed ' + operation + ' waits for explicit reconnect and rechecks the conversation once', async (t) => {
    const r = receiverTest(t);
    const { conversation, agents, storage } = r.client;
    const target = operation === 'open' ? conversation : agents;
    const retry = Promise.withResolvers();
    const initial = target[operation];
    const call = t.mock.method(target, operation, async () => {
      throw Error('offline');
    });
    const subscribe = t.mock.method(conversation, 'subscribe');
    const read = t.mock.method(storage, 'readJson');
    const send = (conversation.send = t.mock.fn());
    await turn();
    r.companion.dismiss();
    await r.poll();
    assert.equal(r.state().chat.status, 'error');
    assert.equal(r.state().chat.projection, undefined);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(call.mock.callCount(), 1);
    call.mock.mockImplementation(async (...args) => {
      await retry.promise;
      return initial(...args);
    });
    const attempts = [r.companion.refresh(), r.companion.refresh()];
    await turn();
    assert.equal(r.state().chat.status, 'loading');
    retry.resolve();
    await Promise.all(attempts);
    await turn();
    assert.equal(call.mock.callCount(), 2);
    assert.equal(subscribe.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(r.state().chat.status, 'ready');
    r.companion.chat.edit('可以继续写');
    assert.equal(r.state().chat.text, '可以继续写');
    assert.equal(send.mock.callCount(), 0);
  });
}

test('reconnecting cannot adopt a different conversation or publish a retired reply', async (t) => {
  const r = receiverTest(t);
  const { conversation, storage } = r.client;
  conversation.open = async () => ({ conversationAnchorId: 'elsewhere' });
  const read = t.mock.method(storage, 'readJson');
  await turn();
  await assert.rejects(r.companion.refresh(), /会话已更换/);
  assert.equal(r.state().chat.status, 'error');
  const gate = Promise.withResolvers();
  conversation.open = () => gate.promise;
  const pending = r.companion.refresh();
  await r.companion.stop();
  gate.reject(Error('late error'));
  await pending;
  assert.equal(r.state().display, undefined);
  assert.equal(r.state().chat.status, 'loading');
  assert.equal(read.mock.callCount(), 0);
});

for (const switching of [false, true]) {
  const label = switching ? 'a deliberate clear during handoff' : 'the latest edit before handoff';
  test('a failed private write preserves ' + label + ' for retry', async (t) => {
    const latest = switching ? '' : '下一句';
    const r = receiverTest(t);
    const { conversation, storage } = r.client;
    const saved = { version: 1, draft: '原来', submission: null };
    const failed = Promise.withResolvers();
    const send = (conversation.send = t.mock.fn());
    storage.readJson = async () => ({ value: structuredClone(saved) });
    const write = (storage.writeJson = t.mock.fn(() => failed.promise));
    await turn();
    r.companion.chat.edit('输入中');
    r.companion.chat.edit(latest);
    if (!switching) {
      failed.reject(Error('full'));
      await turn();
      assert.equal(r.state().chat.unsaved, true);
    }
    r.switch();
    r.successor.resolve(r.next);
    await r.poll();
    if (switching) {
      assert.equal(r.state().chat.status, 'loading');
      failed.reject(Error('full'));
      await turn();
    }
    assert.equal(r.state().chat.status, 'ready');
    assert.equal(r.state().chat.text, latest);
    assert.equal(r.state().chat.unsaved, true);
    assert.equal(write.mock.callCount(), 1);
    write.mock.mockImplementation(async (_, next) => Object.assign(saved, next));
    await r.companion.refresh();
    assert.equal(saved.draft, latest);
    assert.equal(saved.submission, null);
    assert.equal(r.state().chat.unsaved, false);
    assert.equal(write.mock.callCount(), 2);
    assert.equal(send.mock.callCount(), 0);
  });
}

test('an unsaved draft waits for the private receipt and never replaces it', async (t) => {
  const receipt = Promise.withResolvers();
  const r = admissionTest(t, () => receipt.promise, '先发的');
  const { storage } = r.client;
  await turn();
  const sending = r.companion.chat.send();
  await turn();
  const submission = r.state().chat.pending;
  const write = storage.writeJson;
  const read = storage.readJson;
  storage.writeJson = async () => {
    throw Error('full');
  };
  r.companion.chat.edit('下一句');
  receipt.reject(Error('lost receipt'));
  await assert.rejects(sending, /核对/);
  await turn();
  assert.equal(r.state().chat.unsaved, true);
  storage.readJson = async () => {
    throw Error('not ready');
  };
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().chat.status, 'loading');
  assert.equal(r.state().chat.text, '');
  storage.readJson = read;
  storage.writeJson = write;
  await r.companion.refresh();
  assert.deepEqual(r.state().chat.pending, submission);
  assert.equal(r.state().chat.text, '下一句');
  assert.equal(r.state().chat.unsaved, true);
  assert.equal(r.writes.length, 1);
  await r.companion.refresh();
  assert.deepEqual(r.writes[1].submission, submission);
  assert.equal(r.writes[1].draft, '下一句');
  assert.equal(r.submitted.length, 1);
});

test('an unsaved draft cannot cross a binding or outlive authorization', async (t) => {
  const r = receiverTest(t);
  const { agents, storage } = r.client;
  const initial = agents.listReferences;
  storage.writeJson = async () => {
    throw Error('full');
  };
  await turn();
  r.companion.chat.edit('不能串给别人');
  await turn();
  agents.listReferences = async () => [
    { agentHandle: 'partner', agentBinding: 'agent_binding_' + 'z'.repeat(43) },
  ];
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().chat.status, 'ready');
  assert.equal(r.state().chat.text, '');
  r.lifetime.abort();
  agents.listReferences = initial;
  r.companion.connect({ signal: new AbortController().signal, client: r.client });
  await turn();
  assert.equal(r.state().chat.status, 'ready');
  assert.equal(r.state().chat.text, '');
  assert.equal(r.state().chat.unsaved, false);
});

test('revocation stops the draft queue without sending a second write', async (t) => {
  const r = slowDraft(t);
  await turn();
  r.companion.chat.edit('in flight');
  r.companion.chat.edit('not written after account change');
  await r.companion.stop();
  r.lifetime.abort();
  r.gate.resolve();
  await turn();
  assert.equal(r.writes.length, 1);
  assert.equal(r.state().display, undefined);
  assert.equal(r.state().chat.text, '');
});

test('closing during preparation restores the unsent input and never sends it', async (t) => {
  const r = slowDraft(t);
  await turn();
  const send = t.mock.fn();
  r.client.conversation.send = send;
  r.companion.chat.edit('keep me');
  const sending = r.companion.chat.send().catch(() => {});
  await r.companion.stop();
  r.gate.resolve();
  await sending;
  await turn();
  assert.equal(send.mock.callCount(), 0);
  assert.equal(r.saved().submission, null);
  assert.equal(r.saved().draft, 'keep me');
});

test('a different binding can load immediately and never receives the previous draft', async (t) => {
  const r = slowDraft(t);
  await turn();
  r.companion.chat.edit('previous');
  r.companion.chat.edit('private');
  r.client.agents.listReferences = async () => [
    { agentHandle: 'partner', agentBinding: 'agent_binding_' + 'b'.repeat(43) },
  ];
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().chat.status, 'ready');
  assert.equal(r.state().chat.text, '');
  r.gate.resolve();
  await turn();
  assert.equal(r.saved().draft, 'private');
  assert.equal(r.state().chat.text, '');
});

test('explicit app exit releases capture before waiting for the final local draft', async (t) => {
  const r = slowDraft(t, timedConversation);
  await turn();
  r.companion.chat.edit('initial');
  r.companion.chat.edit('final');
  await r.companion.beginCall(45);
  let exited = false;
  const quitting = r.companion.dispose().then(() => (exited = true));
  await turn();
  assert.equal(exited, false);
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.realtime.close.mock.callCount(), 1);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
  r.gate.resolve();
  await quitting;
  assert.equal(r.saved().draft, 'final');
});

test('app exit has a bound when the storage host stops responding', async (t) => {
  const r = slowDraft(t);
  await turn();
  r.companion.chat.edit('initial');
  r.companion.chat.edit('final');
  const quitting = r.companion.dispose();
  await turn();
  t.mock.timers.tick(2000);
  await quitting;
  r.gate.resolve();
  await turn();
  assert.equal(r.writes.length, 1);
});

test('release during the pending-request write saves the original draft and no phantom submission', async (t) => {
  const r = receiverTest(t);
  await turn();
  const chat = r.companion.chat;
  chat.edit('尚未发送');
  await chat.refresh();
  const gate = Promise.withResolvers();
  const requests = [];
  r.client.storage.writeJson = async (_, value) => {
    requests.push(structuredClone(value));
    if (value.submission) await gate.promise;
    return { value };
  };
  r.client.conversation.send = t.mock.fn();
  const sending = chat.send();
  await turn();
  assert.equal(requests[0].draft, '');
  assert.equal(requests[0].submission.text, '尚未发送');
  await r.companion.stop();
  gate.resolve();
  await sending;
  await turn();
  assert.equal(requests.at(-1).submission, null);
  assert.equal(requests.at(-1).draft, '尚未发送');
  assert.equal(r.client.conversation.send.mock.callCount(), 0);
});

test('an unknown admission does not delay release or cause another send', async (t) => {
  const r = receiverTest(t);
  await turn();
  const receipt = Promise.withResolvers();
  let saved;
  r.client.storage.writeJson = async (_, value) => {
    saved = structuredClone(value);
    return { value };
  };
  r.client.conversation.send = t.mock.fn(() => receipt.promise);
  r.companion.chat.edit('核对回执');
  const sending = r.companion.chat.send();
  await turn();
  await r.companion.stop();
  assert.equal(r.state().display, undefined);
  assert.equal(r.client.conversation.send.mock.callCount(), 1);
  receipt.reject(Error('unconfirmed'));
  await assert.rejects(sending, /核对回执/);
  assert.equal(saved.submission.requestId, r.client.conversation.send.mock.calls[0].arguments[0].requestId);
  assert.equal(r.client.conversation.send.mock.callCount(), 1);
});

test('a failed release receipt does not skip local draft shutdown', async (t) => {
  const r = slowDraft(t);
  await turn();
  r.companion.chat.edit('first');
  r.companion.chat.edit('last');
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'release') throw Error('unconfirmed release');
    return receive(input);
  };
  const exiting = assert.rejects(r.companion.dispose(), /unconfirmed release/);
  await turn();
  r.gate.resolve();
  await exiting;
  assert.equal(r.saved().draft, 'last');
});

// An ordinary poll without the old display ID cannot discover a stop the
// owner still needs to confirm. Model only what the public receiver sees.
function observeStop(r) {
  const previous = r.state().display;
  const receive = r.client.embodiment.receive;
  const release = async ({ displayId }) => ({ state: 'released', displayId });
  const receipts = [];
  let missing = false;
  const pollIds = [];
  const port = {
    poll: async (input) => {
      pollIds.push(input.displayId);
      if (input.displayId === previous.displayId) return missing ? release(input) : previous;
      if (!input.displayId) return { state: 'idle' };
      return receive(input);
    },
    release,
    revoke: () => (missing = true),
    receipts,
    pollIds,
    previous,
  };
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'poll') return port.poll(input);
    if (input.action === 'release') {
      receipts.push(input.displayId);
      return port.release(input);
    }
    return receive(input);
  };
  return port;
}

const temporaryError = () =>
  Object.assign(Error('temporary fault'), {
    reasonCode: 'runtime-service-unavailable',
    details: { retryable: true },
  });

// Until the receiver reports suppression, Runtime can still complete the
// old ticket. A visible edge alone does not invalidate it.
async function pendingSpeech(t, action) {
  const r = timedConversation(t);
  await turn();
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 3 });
  const gate = Promise.withResolvers();
  const rx = r.client.embodiment;
  const { receive, request } = rx;
  const reports = [];
  const reads = [];
  let id = 'previous';
  let muted = false;
  const pause = async () => {
    reports.push(action);
    if (reports.length === 1) await gate.promise;
    id = '';
    muted = true;
  };
  rx.request = async (input) => {
    if (input.quiet) await pause();
    else muted = false;
    return request(input);
  };
  rx.receive = async (input) => {
    if (input.action === action) await pause();
    if (input.action === 'visible') {
      reports.push('visible');
      muted = false;
    }
    if (input.action === 'read') {
      reads.push(input.voiceId);
      if (!id || id !== input.voiceId || muted) throw Error('ticket expired');
      return { ...r.state().display, voiceId: id, total: 1, data: Uint8Array.of(1) };
    }
    const next = await receive(input);
    return { ...next, voiceId: id, voiceTurnRef: id, canPlay: !muted };
  };
  const change = (off) => {
    if (action === 'quiet') return r.companion.quiet(off);
    if (action === 'hidden') return r.companion.visible(!off);
    return r.companion.mute(off);
  };
  const pending = change(true);
  await turn();
  const resume = action === 'quiet' ? undefined : change(false);
  await turn();
  return { ...r, gate, reports, reads, pending, resume, issueNext: () => (id = 'new') };
}

for (const action of ['muted', 'hidden', 'quiet']) {
  test(`a stale poll completing after the ${action} receipt never asks for the revoked voice`, async (t) => {
    const r = await pendingSpeech(t, action);
    const late = Promise.withResolvers();
    const rx = r.client.embodiment;
    const receive = rx.receive;
    rx.receive = async (input) => {
      const snapshot = await receive(input);
      if (input.action === 'poll') await late.promise;
      return snapshot;
    };
    await r.poll();
    r.gate.resolve();
    await Promise.all([r.pending, r.resume]);
    await turn();
    late.resolve();
    await turn();
    assert.deepEqual(r.reads, []);
    assert.equal(r.state().error, '');
  });

  test(`a delayed ${action} report immediately blocks an unobserved previous ticket`, async (t) => {
    const r = await pendingSpeech(t, action);
    await r.poll();
    assert.equal(r.playbackStart.mock.callCount(), 0);
    assert.deepEqual(r.reads, []);
    assert.deepEqual(r.reports, [action]);
    r.gate.resolve();
    await Promise.all([r.pending, r.resume]);
    await turn();
    await r.poll();
    assert.equal(r.playbackStart.mock.callCount(), 0);
    if (action === 'quiet') await r.companion.quiet(false);
    r.issueNext();
    await r.poll();
    await r.poll();
    assert.deepEqual(r.reads, ['new']);
    assert.equal(r.playbackStart.mock.callCount(), 1);
  });
}

for (const action of ['muted', 'hidden']) {
  test(`a temporary ${action} failure cannot be bypassed by a queued visible report`, async (t) => {
    const r = await pendingSpeech(t, action);
    r.gate.reject(temporaryError());
    await Promise.allSettled([r.pending, r.resume]);
    await turn();
    await r.poll();
    assert.equal(r.playbackStart.mock.callCount(), 0);
    assert.deepEqual(r.reads, []);
    assert.deepEqual(r.reports, [action, action, 'visible']);
    r.issueNext();
    await r.poll();
    assert.equal(r.playbackStart.mock.callCount(), 1);
  });
}

test('a refused quiet change never revives a ticket already observed while paused', async (t) => {
  const r = await pendingSpeech(t, 'quiet');
  await r.poll();
  r.gate.reject(Error('preference unavailable'));
  await assert.rejects(r.pending, /preference unavailable/);
  await r.poll();
  assert.equal(r.state().display.quiet, false);
  assert.deepEqual(r.reads, []);
  r.issueNext();
  await r.poll();
  assert.deepEqual(r.reads, ['new']);
});

test('a new ticket arriving before the unquiet receipt remains playable once confirmed', async (t) => {
  const r = await pendingSpeech(t, 'quiet');
  r.gate.resolve();
  await r.pending;
  await r.poll();
  const receipt = Promise.withResolvers();
  const rx = r.client.embodiment;
  const request = rx.request;
  rx.request = async (input) => {
    const result = await request(input);
    r.issueNext();
    await receipt.promise;
    return result;
  };
  const unquiet = r.companion.quiet(false);
  await turn();
  await r.poll();
  assert.deepEqual(r.reads, []);
  receipt.resolve();
  await unquiet;
  await r.poll();
  await r.poll();
  assert.deepEqual(r.reads, ['new']);
  assert.equal(r.playbackStart.mock.callCount(), 1);
});

test('a permanent mute failure releases only the unconfirmed grant', async (t) => {
  const r = await pendingSpeech(t, 'muted');
  r.gate.reject(Error('not applied'));
  await assert.rejects(r.pending, /暂停自动播报/);
  await r.resume;
  await r.poll();
  assert.deepEqual(r.reads, []);
  assert.deepEqual(r.reports, ['muted']);
  assert.equal(r.state().display, undefined);
  assert.deepEqual(r.actions.at(-1), { action: 'release', displayId: 'd1' });
});

test('a late hidden receipt cannot unmute or block the next display', async (t) => {
  const r = await pendingSpeech(t, 'hidden');
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().display.displayId, 'd2');
  r.gate.reject(temporaryError());
  await turn();
  r.issueNext();
  await r.poll();
  assert.deepEqual(r.reads, ['new']);
  assert.deepEqual(r.reports, ['hidden', 'visible']);
  assert.equal(r.playbackStart.mock.callCount(), 1);
  assert.equal(r.state().error, '');
});

test('an unconfirmed suppression survives a poll outage on the same grant', async (t) => {
  const r = await pendingSpeech(t, 'muted');
  const rx = r.client.embodiment;
  const receive = rx.receive;
  rx.receive = async (input) => {
    if (input.action === 'poll') throw temporaryError();
    return receive(input);
  };
  await r.poll();
  assert.equal(r.state().opening, 'recovering');
  rx.receive = receive;
  await r.poll();
  assert.equal(r.state().display.displayId, 'd1');
  assert.equal(r.state().opening, undefined);
  await r.poll();
  assert.deepEqual(r.reports, ['muted']);
  r.gate.reject(temporaryError());
  await Promise.all([r.pending, r.resume]);
  await r.poll();
  assert.deepEqual(r.reports, ['muted', 'muted', 'visible']);
  assert.deepEqual(r.reads, []);
  r.issueNext();
  await r.poll();
  assert.deepEqual(r.reads, ['new']);
});

test('partner quiet does not block or interrupt an explicit reading', async (t) => {
  const r = timedConversation(t);
  const { conversation, embodiment } = r.client;
  const { snapshot } = conversation;
  const reply = {
    turnId: 'turn',
    messageId: 'manual',
    role: 'assistant',
    partial: false,
    parts: [{ kind: 'text', text: '再听一次' }],
  };
  conversation.snapshot = async () => ({ ...(await snapshot()), messages: [reply] });
  conversation.renderVoice = async () => ({ status: 'ready', artifactId: 'audio' });
  conversation.readArtifact = async () => ({ bytes: Uint8Array.of(1) });
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 3 });
  await turn();
  const gate = Promise.withResolvers();
  const request = embodiment.request;
  embodiment.request = (input) => gate.promise.then(() => request(input));
  const quiet = r.companion.quiet(true);
  await r.companion.read('manual');
  assert.equal(r.playbackStart.mock.callCount(), 1);
  gate.resolve();
  await quiet;
  await r.poll();
  assert.equal(r.state().display.quiet, true);
  assert.equal(r.state().reading, 'manual');
  assert.equal(r.playbackStop.mock.callCount(), 0);
});

test('a hidden grant stays hidden through an outage, including the pending preview and recovery window', async (t) => {
  const r = receiverTest(t);
  await turn();
  const port = observeStop(r);
  const initial = port.poll;
  await r.companion.mute(true);
  r.companion.visible(false);
  await turn();
  const offset = r.actions.length;
  port.poll = async () => {
    throw temporaryError();
  };
  await r.poll();
  assert.equal(r.state().opening, 'recovering');
  await r.companion.preview('self');
  assert.equal(r.prepare.mock.callCount(), 1);
  assert.equal(r.state().preview, undefined);
  await r.companion.endPreview();
  assert.deepEqual(port.receipts, []);
  port.poll = initial;
  await r.poll();
  assert.equal(r.state().display.displayId, 'd1');
  assert.equal(r.state().visible, false);
  assert.equal(r.state().muted, true);
  assert.equal(r.state().opening, undefined);
  assert.deepEqual(
    r.actions.slice(offset).map((a) => a.action),
    ['hidden'],
  );
  port.poll = async () => ({ ...port.previous, recall: true });
  await r.poll();
  assert.equal(r.actions.at(-1).action, 'recall');
  r.companion.visible(true);
  await turn();
  assert.equal(r.actions.at(-1).action, 'muted');
});

for (const scenario of ['explicit', 'newer hide', 'different anchor']) {
  test(
    'recovery checks the exact owner and the latest visibility before recall: ' + scenario,
    async (t) => {
      const r = receiverTest(t);
      await turn();
      const port = observeStop(r);
      r.companion.visible(false);
      await turn();
      const offset = r.actions.length;
      port.poll = async () => {
        throw temporaryError();
      };
      await r.poll();
      const gate = Promise.withResolvers();
      port.poll = () => gate.promise;
      await r.poll();
      if (scenario === 'newer hide') {
        r.companion.visible(true);
        r.companion.visible(false);
      }
      gate.resolve({
        ...port.previous,
        recall: true,
        ...(scenario === 'different anchor' ? { conversationAnchorId: 'elsewhere' } : {}),
      });
      await turn();
      assert.equal(r.state().visible, false);
      assert.equal(r.state().opening, undefined);
      assert.equal(
        r.actions.slice(offset).filter((a) => a.action === 'recall').length,
        scenario === 'explicit' ? 1 : 0,
      );
      if (scenario === 'different anchor') {
        assert.equal(r.state().display, undefined);
        assert.equal(r.prepare.mock.callCount(), 1);
      } else assert.equal(r.state().display?.displayId, 'd1');
      if (scenario === 'newer hide') assert.equal(r.actions.at(-1).action, 'hidden');
    },
  );
}

test('a delayed old release does not make the waiting panel a preview destination', async (t) => {
  const r = receiverTest(t);
  await turn();
  const receive = r.client.embodiment.receive;
  const gate = Promise.withResolvers();
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'release') await gate.promise;
    return receive(input);
  };
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().opening, 'handoff');
  assert.equal(r.state().display, undefined);
  await r.companion.preview('self');
  await r.companion.endPreview();
  gate.resolve();
  await turn();
  assert.equal(r.prepare.mock.callCount(), 2);
  assert.equal(r.state().display?.displayId, 'd2');
  assert.equal(r.state().opening, undefined);
});

test('back from a local preview cannot abort a new formal activation', async (t) => {
  const r = receiverTest(t);
  await turn();
  await r.companion.stop();
  await r.companion.preview('self');
  assert.ok(r.state().preview);
  const receive = r.client.embodiment.receive;
  const gate = Promise.withResolvers();
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'activate') await gate.promise;
    return receive(input);
  };
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  await r.companion.endPreview();
  gate.resolve();
  await turn();
  assert.equal(r.state().display?.displayId, 'd2');
  assert.ok(!r.actions.some((a) => a.action === 'release' && a.displayId === 'd2'));
});

test('failed recovery stops blocking local work only after the final exact attempt', async (t) => {
  const r = receiverTest(t);
  await turn();
  const port = observeStop(r);
  port.poll = async () => {
    throw temporaryError();
  };
  for (let i = 0; i < 3; i++) {
    await r.poll();
    assert.equal(r.state().opening, 'recovering');
    await r.companion.preview('self');
    assert.equal(r.state().preview, undefined);
  }
  await r.poll();
  assert.equal(r.state().opening, undefined);
  assert.match(r.state().error, /未确认/);
  assert.deepEqual(port.receipts, []);
  await r.companion.preview('self');
  assert.equal(r.state().preview.name, '奶糖');
  await r.companion.endPreview();
  assert.equal(r.state().preview, undefined);
  assert.deepEqual(port.receipts, []);
});

test('an explicit stop cancels an exact recovery rather than letting its late reply reveal the grant', async (t) => {
  const r = receiverTest(t);
  await turn();
  const port = observeStop(r);
  port.poll = async () => {
    throw temporaryError();
  };
  await r.poll();
  const waiting = Promise.withResolvers();
  port.poll = () => waiting.promise;
  await r.poll();
  await r.companion.stop();
  waiting.resolve({ ...port.previous, recall: true });
  await turn();
  assert.equal(r.state().opening, undefined);
  assert.equal(r.state().display, undefined);
  assert.deepEqual(port.receipts, ['d1']);
  assert.equal(r.prepare.mock.callCount(), 1);
});

test('poll outage silences the device immediately and checks the old ID before acknowledging a handoff', async (t) => {
  const r = timedConversation(t);
  await turn();
  const port = observeStop(r);
  const initial = port.poll;
  const voice = { ...port.previous, voiceId: 'ticket', voiceTurnRef: 'turn' };
  const read = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) =>
    input.action === 'read' ? { ...voice, total: 1, data: Uint8Array.of(1) } : read(input);
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 1 });
  port.poll = async () => voice;
  await r.poll();
  assert.equal(r.playbackStart.mock.callCount(), 1);
  port.poll = async () => {
    throw temporaryError();
  };
  await r.poll();
  assert.equal(r.playbackStop.mock.callCount(), 1);
  assert.equal(r.state().playing, false);
  assert.deepEqual(port.receipts, []);
  port.revoke();
  port.poll = initial;
  await r.poll();
  await r.poll();
  assert.deepEqual(port.pollIds, ['d1', undefined]);
  assert.deepEqual(port.receipts, ['d1']);
});

test('recovered active display cannot replay a ticket even when the reconnect snapshot no longer lists it', async (t) => {
  const r = timedConversation(t);
  await turn();
  const port = observeStop(r);
  const initial = port.poll;
  const voice = { ...port.previous, voiceId: 'earlier', voiceTurnRef: 'turn' };
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) =>
    input.action === 'read' ? { ...voice, total: 1, data: Uint8Array.of(1) } : receive(input);
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 1 });
  port.poll = async () => voice;
  await r.poll();
  port.poll = async () => {
    throw temporaryError();
  };
  await r.poll();
  port.poll = initial;
  await r.poll();
  assert.equal(r.state().display?.displayId, 'd1');
  port.poll = async () => voice;
  await r.poll();
  assert.deepEqual(port.receipts, []);
  assert.equal(r.playbackStart.mock.callCount(), 1);
  assert.equal(r.playbackStop.mock.callCount(), 1);
});

for (const [name, fail, attempts] of [
  [
    'temporary',
    () => {
      throw temporaryError();
    },
    4,
  ],
  [
    'permanent',
    () => {
      throw Object.assign(Error('denied'), { reasonCode: 'local-app-access-denied', retryable: true });
    },
    1,
  ],
  [
    'text only',
    () => {
      throw Error('{"retryable":true}');
    },
    1,
  ],
  ['other grant', () => ({ state: 'released', displayId: 'unrelated' }), 1],
  ['not released', () => ({ state: 'active', displayId: 'd1' }), 1],
]) {
  test(`stop failure (${name}) never claims success or retries indefinitely`, async (t) => {
    const r = receiverTest(t);
    await turn();
    const port = observeStop(r);
    port.revoke();
    port.release = fail;
    for (let i = 0; i < 9; i++) await r.poll();
    assert.deepEqual(port.receipts, Array(attempts).fill('d1'));
    assert.match(r.state().error, /停声回执未确认/);
    assert.equal(r.state().display, undefined);
  });
}

test('an unconfirmed release is retried only on the old display without stopping the new one', async (t) => {
  const r = timedConversation(t);
  await turn();
  const original = r.client.embodiment.receive;
  const releases = [];
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'release') {
      releases.push(input.displayId);
      if (releases.length === 1) throw temporaryError();
    }
    return original(input);
  };
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().display.displayId, 'd2');
  await r.companion.beginCall(45);
  await r.poll();
  assert.deepEqual(releases, ['d1', 'd1']);
  assert.equal(r.state().call.capture, 'active');
  assert.equal(r.captureStop.mock.callCount(), 0);
  assert.equal(r.next.dispose.mock.callCount(), 0);
  assert.equal(r.state().error, '');
});

test('a failed close keeps the release pending until the original session confirms', async (t) => {
  const r = timedConversation(t);
  await turn();
  const port = observeStop(r);
  await r.companion.beginCall(45);
  const receipt = Promise.withResolvers();
  r.realtime.close.mock.mockImplementationOnce(() => receipt.promise);
  port.revoke();
  await r.poll();
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.deepEqual(port.receipts, []);
  receipt.reject(temporaryError());
  await turn();
  assert.deepEqual(port.receipts, []);
  await r.poll();
  assert.deepEqual(port.receipts, ['d1']);
  assert.equal(r.realtime.close.mock.callCount(), 2);
  assert.deepEqual(r.realtime.close.mock.calls[1].arguments, r.realtime.close.mock.calls[0].arguments);
  assert.equal(r.realtime.appendInput.mock.callCount(), 0);
});

test('a poll failure followed by unconfirmed input cancellation cannot falsely acknowledge a release', async (t) => {
  const r = receiverTest(t);
  await turn();
  const port = observeStop(r);
  port.revoke();
  const poll = port.poll;
  port.poll = async () => {
    throw temporaryError();
  };
  r.companion.input.cancel = async () => {
    throw Error('device still open');
  };
  await r.poll();
  port.poll = poll;
  await r.poll();
  assert.deepEqual(port.receipts, []);
  assert.match(r.state().error, /未确认关闭/);
});

for (const crossing of ['revocation', 'replacement']) {
  test(`no display release crosses a ${crossing} while media shutdown is pending`, async (t) => {
    const r = receiverTest(t);
    await turn();
    const port = observeStop(r);
    const gate = Promise.withResolvers();
    r.companion.input.cancel = () => gate.promise;
    port.revoke();
    const after = [];
    let stop;
    if (crossing === 'revocation') {
      await r.poll();
      r.lifetime.abort();
    } else {
      stop = r.companion.stop();
      await turn();
      r.companion.connect({
        signal: new AbortController().signal,
        client: {
          ...r.client,
          embodiment: {
            receive: async (input) => {
              after.push(input.action);
              return { state: 'idle' };
            },
          },
        },
      });
    }
    gate.resolve();
    await stop;
    await turn();
    assert.deepEqual(port.receipts, []);
    assert.equal(after.includes('release'), false);
  });
}

test('a late retry closes only the previous realtime session while its replacement is already recording', async (t) => {
  const r = timedConversation(t);
  await turn();
  const released = [];
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'release') released.push(input.displayId);
    return receive(input);
  };
  await r.companion.beginCall(45);
  r.realtime.close.mock.mockImplementationOnce(async () => {
    throw temporaryError();
  });
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().display.displayId, 'd2');
  assert.match(r.state().error, /未确认关闭/);
  assert.deepEqual(released, []);
  const control = { ...r.opened.control, realtimeSessionId: 'replacement', generation: '2' };
  r.realtime.open.mock.mockImplementationOnce(async () => ({ ...r.opened, ...control, control }));
  await r.companion.beginCall(45);
  await r.poll();
  assert.equal(r.realtime.close.mock.callCount(), 2);
  assert.deepEqual(r.realtime.close.mock.calls[0].arguments, r.realtime.close.mock.calls[1].arguments);
  assert.equal(r.realtime.close.mock.calls[1].arguments[0].realtimeSessionId, 'session');
  assert.equal(r.captureStop.mock.callCount(), 1);
  assert.equal(r.state().call.control.realtimeSessionId, 'replacement');
  assert.equal(r.state().call.capture, 'active');
  assert.deepEqual(released, ['d1']);
});

test('an expired scope never retries a queued stop', async (t) => {
  const r = receiverTest(t);
  await turn();
  const port = observeStop(r);
  port.revoke();
  port.release = async () => {
    throw temporaryError();
  };
  await r.poll();
  r.lifetime.abort();
  await r.poll();
  assert.deepEqual(port.receipts, ['d1']);
});

test('a lost acknowledgement can be retried on the same display without being handed to another session', async (t) => {
  const r = receiverTest(t);
  await turn();
  const port = observeStop(r);
  port.revoke();
  const safe = port.release;
  port.release = async (input) => {
    const accepted = await safe(input);
    if (port.receipts.length === 1) throw temporaryError();
    return accepted;
  };
  await r.poll();
  await r.poll();
  await r.poll();
  assert.deepEqual(port.receipts, ['d1', 'd1']);
  assert.equal(r.state().error, '');
  assert.equal(r.first.dispose.mock.callCount(), 1);
});

function recordingDevices(t) {
  const streams = [];
  const trackStop = t.mock.fn();
  const getUserMedia = t.mock.fn(async () => {
    const stream = audioStream(trackStop);
    streams.push(stream);
    return stream;
  });
  navigator.mediaDevices = { getUserMedia };
  globalThis.MediaRecorder = class extends EventTarget {
    state = 'inactive';
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.onstop?.();
    }
  };
  t.after(() => {
    delete navigator.mediaDevices;
    delete globalThis.MediaRecorder;
  });

  return { trackStop, getUserMedia, streams };
}

test('explicit recording retry clears only an earlier capture error and never retries itself', async (t) => {
  const r = receiverTest(t);
  await turn();
  const { trackStop, getUserMedia } = recordingDevices(t);
  getUserMedia.mock.mockImplementationOnce(async () => {
    throw new DOMException('private', 'NotAllowedError');
  });
  r.companion.chat.edit('保留');
  const start = () => r.companion.input.start().catch(r.companion.report);
  await start();
  await r.poll();
  assert.match(r.state().error, /麦克风权限/);
  assert.doesNotMatch(r.state().error, /private/);
  assert.equal(r.state().recording, 'idle');
  assert.equal(getUserMedia.mock.callCount(), 1);
  await start();
  assert.equal(r.state().recording, 'recording');
  assert.equal(r.state().error, '');
  await r.companion.input.cancel();
  r.companion.report(Error('旧窗口停声未确认'));
  await start();
  assert.equal(r.state().error, '旧窗口停声未确认');
  await r.companion.input.cancel();
  assert.equal(trackStop.mock.callCount(), 2);
  assert.equal(r.state().chat.text, '保留');
  assert.equal(r.state().chat.pending, null);
});

test('the panel sees lost input immediately, keeps the draft and ignores retired tracks after switching', async (t) => {
  const r = receiverTest(t);
  await turn();
  const { streams, getUserMedia } = recordingDevices(t);
  const transcribeVoice = t.mock.fn(),
    send = t.mock.fn();
  Object.assign(r.client.conversation, { transcribeVoice, send });
  r.companion.chat.edit('不发送的文字');
  const first = r.companion.input;
  await first.start();
  const track = streams[0].getAudioTracks()[0];
  track.readyState = 'ended';
  track.dispatchEvent(new Event('ended'));
  await turn();
  assert.equal(r.state().recording, 'idle');
  assert.match(r.state().error, /中断.*丢弃/);
  assert.equal(r.state().chat.text, '不发送的文字');
  await first.finish(send);
  assert.equal(getUserMedia.mock.callCount(), 1);
  await first.start();
  assert.equal(r.state().error, '');
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().display.displayId, 'd2');
  await r.companion.input.start();
  streams[1].dispatchEvent(new Event('inactive'));
  await turn();
  assert.equal(r.state().recording, 'recording');
  assert.equal(r.state().error, '');
  assert.equal(transcribeVoice.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(r.state().chat.pending, null);
  await r.companion.input.cancel();
});

// Runtime returns a pending prepare first. With no pending work, only a
// poll carrying the original display ID can recover its active relation.
async function activationReceipt(t, mode = 'approved', setup = receiverTest) {
  const r = setup(t);
  await turn();
  const old = r.state().display;
  const request = { ...old, displayId: 'd2', state: 'prepare', revision: '6' };
  const active = {
    ...request,
    state: 'active',
    voiceId: 'earlier',
    voiceTurnRef: 'turn-one',
    canPlay: true,
  };
  const wire = [];
  let prepared = true,
    accepted = false;
  const check = Promise.withResolvers();
  const transport = r.client.embodiment;
  transport.receive = async (input) => {
    const { action, displayId } = input;
    wire.push([action, displayId]);
    if (action === 'activate') {
      if (mode !== 'not-applied') {
        prepared = false;
        accepted = true;
      }
      throw temporaryError();
    }
    if (action === 'poll') {
      if (displayId === 'd2' && wire.filter(([a]) => a === 'activate').length === 1) return check.promise;
      if (prepared) return request;
      if (displayId === 'd2' && accepted) return active;
      if (displayId === 'd1' && !accepted) return old;
      if (!displayId) return { state: 'idle', displayId: '' };
      return { state: 'released', displayId };
    }
    if (action === 'reject') {
      if (accepted) throw Error('already active');
      prepared = false;
    }
    if (action === 'release' || action === 'reject') return { state: 'released', displayId };
    return active;
  };
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  return { ...r, old, request, active, wire, check };
}

test('a lost activation receipt recovers only the exact approved work without a second activation or old voice', async (t) => {
  const r = await activationReceipt(t, 'approved', timedConversation);
  assert.deepEqual(r.wire, [
    ['poll', 'd1'],
    ['activate', 'd2'],
    ['poll', 'd2'],
  ]);
  r.check.resolve(r.active);
  await turn();
  await r.poll();
  assert.equal(r.state().display.displayId, 'd2');
  assert.equal(r.next.mount.mock.callCount(), 1);
  assert.equal(r.first.dispose.mock.callCount(), 1);
  assert.equal(r.playbackStart.mock.callCount(), 0);
  assert.deepEqual(r.wire, [
    ['poll', 'd1'],
    ['activate', 'd2'],
    ['poll', 'd2'],
    ['release', 'd1'],
    ['visible', 'd2'],
    ['poll', 'd2'],
  ]);
});

test('a missing activation request rejects only the unapproved candidate and keeps the previous partner', async (t) => {
  const r = await activationReceipt(t, 'not-applied');
  r.check.resolve(r.request);
  await turn();
  await r.poll();
  assert.equal(r.state().display.displayId, 'd1');
  assert.equal(r.first.dispose.mock.callCount(), 0);
  assert.equal(r.next.mount.mock.callCount(), 0);
  assert.equal(r.next.dispose.mock.callCount(), 1);
  assert.deepEqual(r.wire, [
    ['poll', 'd1'],
    ['activate', 'd2'],
    ['poll', 'd2'],
    ['reject', 'd2'],
    ['poll', 'd1'],
  ]);
});

for (const [field, value] of [
  ['agentHandle', 'another'],
  ['conversationAnchorId', 'other'],
  ['displayId', 'd3'],
  ['revision', '7'],
  ['format', 'vrm'],
  ['hasMotion', true],
]) {
  test(`an activation recovery cannot substitute a different ${field}`, async (t) => {
    const r = await activationReceipt(t);
    r.check.resolve({ ...r.active, [field]: value });
    await turn();
    assert.equal(r.next.mount.mock.callCount(), 0);
    assert.equal(r.first.dispose.mock.callCount(), 0);
    assert.equal(r.state().display.displayId, 'd1');
    assert.deepEqual(r.wire.slice(-2), [
      ['poll', 'd2'],
      ['release', 'd2'],
    ]);
    assert.ok(r.wire.every(([action]) => action !== 'visible'));
  });
}

test('a newer pending display cannot be activated or rejected by the lost-receipt check', async (t) => {
  const r = await activationReceipt(t);
  r.check.resolve({ ...r.request, displayId: 'd3', agentHandle: 'other' });
  await turn();
  assert.deepEqual(r.wire.slice(-2), [
    ['poll', 'd2'],
    ['release', 'd2'],
  ]);
  assert.equal(r.next.mount.mock.callCount(), 0);
});

test('scope revocation while recovering an activation forbids stale requests and late rendering', async (t) => {
  const r = await activationReceipt(t);
  r.lifetime.abort();
  r.check.resolve(r.active);
  await turn();
  assert.equal(r.state().display, undefined);
  assert.equal(r.next.mount.mock.callCount(), 0);
  assert.equal(r.next.dispose.mock.callCount(), 1);
  assert.deepEqual(r.wire, [
    ['poll', 'd1'],
    ['activate', 'd2'],
    ['poll', 'd2'],
  ]);
});

test('a cold receiver verifies an activation with a lost reply by its display ID before showing', async (t) => {
  const r = receiverTest(t);
  const receive = r.client.embodiment.receive;
  let approved = false;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'activate') {
      approved = true;
      await receive(input);
      throw Error('response lost');
    }
    if (approved && input.action === 'poll' && !input.displayId) return { state: 'idle' };
    return receive(input);
  };
  await turn();
  assert.equal(r.state().display?.displayId, 'd1');
  assert.equal(r.prepare.mock.callCount(), 1);
  assert.deepEqual(r.actions, [
    { action: 'poll' },
    { action: 'activate', displayId: 'd1' },
    { action: 'poll', displayId: 'd1' },
    { action: 'recall' },
    { action: 'visible', displayId: 'd1' },
  ]);
});

test('a manual stop while activation is being verified cannot show its late grant', async (t) => {
  const r = await activationReceipt(t);
  await r.companion.stop();
  r.check.resolve(r.active);
  await turn();
  assert.equal(r.state().display, undefined);
  assert.equal(r.next.mount.mock.callCount(), 0);
  assert.equal(r.next.dispose.mock.callCount(), 1);
  assert.deepEqual(r.wire.slice(-2), [
    ['release', 'd1'],
    ['release', 'd2'],
  ]);
});

test('an unconfirmed activation silences the old voice before verification and never replays the candidate ticket', async (t) => {
  const r = timedConversation(t);
  await turn();
  const old = { ...r.state().display, voiceId: 'old', voiceTurnRef: 'old-turn' };
  const next = { ...old, displayId: 'd2', revision: '6', voiceId: 'new' };
  const check = Promise.withResolvers();
  const reads = [];
  let prepare = false;
  const calls = [];
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 1 });
  r.client.embodiment.receive = async (input) => {
    calls.push(input.action);
    if (input.action === 'poll' && input.displayId === 'd2') return check.promise;
    if (input.action === 'poll') return prepare ? { ...next, state: 'prepare' } : old;
    if (input.action === 'read') {
      reads.push(input.voiceId);
      return { ...old, total: 1, data: Uint8Array.of(3) };
    }
    if (input.action === 'activate') return { ...next, displayId: 'wrong' };
    if (input.action === 'release') return { state: 'released', displayId: input.displayId };
    return next;
  };
  await r.poll();
  assert.equal(r.playbackStart.mock.callCount(), 1);
  r.switch();
  r.successor.resolve(r.next);
  prepare = true;
  await r.poll();
  assert.equal(r.playbackStop.mock.callCount(), 1);
  assert.equal(r.state().playing, false);
  assert.equal(r.next.mount.mock.callCount(), 0);
  check.resolve(next);
  await turn();
  await r.poll();
  assert.deepEqual(reads, ['old']);
  assert.equal(calls.filter((a) => a === 'activate').length, 1);
  assert.equal(r.playbackStart.mock.callCount(), 1);
  assert.equal(r.state().display?.displayId, 'd2');
});

test('loss of both replies abandons only the unshown work and preserves the old draft', async (t) => {
  const r = await activationReceipt(t);
  r.companion.chat.edit('只属于原伙伴');
  r.check.reject(temporaryError());
  await turn();
  assert.deepEqual(r.wire.slice(-2), [
    ['poll', 'd2'],
    ['release', 'd2'],
  ]);
  assert.equal(r.next.mount.mock.callCount(), 0);
  assert.match(r.state().error, /未能确认新的展示/);
  assert.equal(r.state().chat.text, '只属于原伙伴');
  assert.equal(r.state().display?.displayId, 'd1');
});

test('an explicit session rejection never reuses that authorization to query or show the work', async (t) => {
  const r = receiverTest(t);
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) => {
    const reply = await receive(input);
    if (input.action === 'activate')
      throw Object.assign(Error('expired'), { reasonCode: 'local-app-session-revoked' });
    return reply;
  };
  await turn();
  assert.equal(r.first.mount.mock.callCount(), 0);
  assert.deepEqual(r.actions, [{ action: 'poll' }, { action: 'activate', displayId: 'd1' }]);
});

test('a persistent prepare after an unconfirmed rejection cannot submit activate twice', async (t) => {
  const r = await activationReceipt(t, 'not-applied');
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'reject') throw temporaryError();
    return receive(input);
  };
  r.check.resolve(r.request);
  await turn();
  await r.poll();
  await r.poll();
  assert.equal(r.wire.filter(([action]) => action === 'activate').length, 1);
  assert.equal(r.state().display?.displayId, 'd1');
  assert.equal(r.next.mount.mock.callCount(), 0);
});

test('a revoked session during exact verification never triggers another command', async (t) => {
  const r = await activationReceipt(t);
  r.check.reject(Object.assign(Error('expired'), { reasonCode: 'LOCAL_APP_SESSION_REVOKED' }));
  await turn();
  assert.equal(r.next.mount.mock.callCount(), 0);
  assert.equal(r.next.dispose.mock.callCount(), 1);
  assert.deepEqual(r.wire, [
    ['poll', 'd1'],
    ['activate', 'd2'],
    ['poll', 'd2'],
  ]);
});

function admissionTest(t, send, initial = '') {
  const r = receiverTest(t);
  const saved = new Map();
  const writes = [];
  r.client.storage.readJson = async (path) => ({
    value: structuredClone(saved.get(path) ?? { version: 1, draft: initial, submission: null }),
  });
  r.client.storage.writeJson = async (path, value) => {
    writes.push(structuredClone(value));
    saved.set(path, structuredClone(value));
    return { value };
  };
  r.client.conversation.send = t.mock.fn(send);
  return {
    ...r,
    writes,
    get submitted() {
      return r.client.conversation.send.mock.calls;
    },
  };
}

for (const [reasonCode, message] of [
  ['AGENT_BUSY', /伙伴.*忙/],
  ['agent-busy', /伙伴.*忙/],
  ['AI_CONFIG_NOT_FOUND', /Nimi Home/],
  ['ai-config-not-found', /Nimi Home/],
]) {
  test(
    'a first-send refusal releases only that request and leaves the draft editable: ' + reasonCode,
    async (t) => {
      let refused = true;
      const r = admissionTest(t, async () => {
        if (refused)
          throw Object.assign(Error('private transport details'), { reasonCode, retryable: true });
        return { turnId: 'admitted' };
      });
      await turn();
      const chat = r.companion.chat;
      chat.edit('  保留前后空格  ');
      await chat.send();
      assert.equal(r.state().chat.pending, null);
      assert.equal(r.state().chat.text, '  保留前后空格  ');
      assert.match(r.state().chat.refusal, message);
      assert.match(r.state().chat.refusal, /未发送/);
      assert.doesNotMatch(r.state().chat.refusal, /private/);
      assert.equal(r.writes.at(-1).submission, null);
      assert.equal(r.writes.at(-1).draft, '  保留前后空格  ');
      await chat.refresh();
      await r.poll();
      assert.equal(r.submitted.length, 1);
      const firstId = r.submitted[0].arguments[0].requestId;
      refused = false;
      chat.edit('已编辑');
      assert.equal(r.state().chat.refusal, undefined);
      await chat.send();
      assert.equal(r.submitted.length, 2);
      assert.notEqual(r.submitted[1].arguments[0].requestId, firstId);
      assert.equal(r.state().chat.text, '');
      assert.equal(r.writes.at(-1).submission, null);
      assert.equal(r.writes.at(-1).draft, '');
    },
  );
}

for (const verdict of ['accepted', 'refused']) {
  test('a receipt arriving as the display closes settles the original draft once: ' + verdict, async (t) => {
    const receipt = Promise.withResolvers();
    const r = admissionTest(t, () => receipt.promise, verdict === 'refused' ? '  你好  ' : '');
    await turn();
    const chat = r.companion.chat;
    if (verdict === 'accepted') chat.edit('  你好  ');
    const sending = chat.send();
    await turn();
    assert.equal(r.submitted.length, 1);
    const closing = r.companion.stop();
    if (verdict === 'accepted') receipt.resolve({ turnId: 'first' });
    else receipt.reject({ reasonCode: 'AGENT_BUSY' });
    await Promise.all([sending, closing]);
    assert.equal(r.state().chat.text, '');
    assert.equal(r.state().chat.refusal, undefined);
    r.switch();
    r.successor.resolve(r.next);
    await r.poll();
    const expected = verdict === 'accepted' ? '' : '  你好  ';
    assert.equal(r.state().chat.status, 'ready');
    assert.equal(r.state().chat.pending, null);
    assert.equal(r.state().chat.text, expected);
    assert.equal(r.writes.at(-1).draft, expected);
    assert.equal(r.writes.at(-1).submission, null);
    assert.equal(r.submitted.length, 1);
  });
}

test('closing after dispatch keeps a refused transcript with its original draft only', async (t) => {
  const receipt = Promise.withResolvers();
  const r = admissionTest(t, () => receipt.promise, '原文');
  await turn();
  const capture = recordingFor(r, async () => ({ text: '录音' }));
  await capture.start();
  const sending = capture.finish((text, signal) => r.companion.chat.send(text, signal));
  await turn();
  assert.equal(r.submitted.length, 1);
  const closing = r.companion.stop();
  receipt.reject({ reasonCode: 'AGENT_BUSY' });
  await Promise.all([sending, closing]);
  assert.equal(r.writes.at(-1).submission, null);
  assert.equal(r.writes.at(-1).draft, '原文 录音');
  assert.equal(r.state().chat.text, '');
  assert.equal(r.submitted.length, 1);
});

test('revocation forbids a final receipt write even while the old display is closing', async (t) => {
  const receipt = Promise.withResolvers();
  const r = admissionTest(t, () => receipt.promise, '上一位伙伴');
  await turn();
  const sending = r.companion.chat.send();
  await turn();
  assert.equal(r.writes.length, 1);
  const closing = r.companion.stop();
  r.lifetime.abort();
  receipt.resolve({ turnId: 'first' });
  await Promise.all([sending, closing]);
  assert.equal(r.writes.length, 1);
  assert.equal(r.state().chat.text, '');
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.submitted.length, 1);
});

test('pasting the same sentence once keeps a separate draft after checking a lost receipt', async (t) => {
  const receipt = Promise.withResolvers();
  const r = admissionTest(t, () => receipt.promise, '你好');
  await turn();
  const chat = r.companion.chat;
  const sending = chat.send();
  await turn();
  const { requestId } = r.submitted[0].arguments[0];
  chat.edit('你好');
  receipt.reject(Error('lost receipt'));
  await assert.rejects(sending, /核对/);
  await turn();
  assert.equal(r.state().chat.unsaved, false);
  assert.equal(r.state().chat.text, '你好');
  assert.equal(r.writes.at(-1).submission.requestId, requestId);
  assert.equal(r.writes.at(-1).draft, '你好');
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().chat.pending.requestId, requestId);
  const snapshot = r.client.conversation.snapshot;
  r.client.conversation.snapshot = async () => ({
    ...(await snapshot()),
    turns: [{ requestId, turnId: 'first' }],
  });
  await r.companion.chat.reconcile(false);
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.state().chat.text, '你好');
  assert.equal(r.writes.at(-1).submission, null);
  assert.equal(r.writes.at(-1).draft, '你好');
  assert.equal(r.submitted.length, 1);
});

for (const verdict of ['accepted', 'unknown']) {
  test('the input is free for the next sentence while admission is pending: ' + verdict, async (t) => {
    const receipt = Promise.withResolvers();
    const r = admissionTest(t, () => receipt.promise, '第一句');
    await turn();
    const chat = r.companion.chat;
    const sending = chat.send();
    assert.equal(r.state().chat.text, '');
    await turn();
    assert.equal(r.state().chat.sending, true);
    assert.equal(r.state().chat.text, '');
    assert.equal(r.state().chat.pending.text, '第一句');
    assert.equal(r.writes.at(-1).draft, '');
    chat.edit('第二句');
    await chat.send();
    assert.equal(r.submitted.length, 1);
    const id = r.submitted[0].arguments[0].requestId;
    assert.equal(r.writes.at(-1).submission.requestId, id);
    assert.equal(r.writes.at(-1).draft, '第二句');
    if (verdict === 'accepted') {
      receipt.resolve({ turnId: 'accepted' });
      await sending;
    } else {
      receipt.reject(Error('lost receipt'));
      await assert.rejects(sending, /核对/);
    }
    assert.equal(r.state().chat.text, '第二句');
    assert.equal(r.state().chat.sending, false);
    r.switch();
    r.successor.resolve(r.next);
    await r.poll();
    assert.equal(r.state().chat.text, '第二句');
    assert.equal(r.state().chat.pending?.requestId, verdict === 'accepted' ? undefined : id);
    assert.equal(r.submitted.length, 1);
  });
}

for (const failure of ['hidden', 'save failed']) {
  for (const next of ['', '下一句']) {
    const action = next ? 'keeps the next draft' : 'restores the first draft';
    test('a stopped send ' + action + ': ' + failure, async (t) => {
      const gate = Promise.withResolvers();
      const r = admissionTest(t, async () => assert.fail('no send'), '原问题');
      await turn();
      const chat = r.companion.chat;
      const write = r.client.storage.writeJson;
      r.client.storage.writeJson = async (path, value) => {
        if (value.submission) await gate.promise;
        return write(path, value);
      };
      const sending = chat.send();
      await turn();
      const whileSaving = r.state().chat.text;
      if (next) chat.edit(next);
      if (failure === 'hidden') {
        r.companion.visible(false);
        gate.resolve();
      } else gate.reject(Error('full'));
      await sending;
      r.companion.visible(true);
      assert.equal(whileSaving, '');
      assert.equal(r.state().chat.text, next || '原问题');
      assert.equal(r.state().chat.pending, null);
      assert.equal(r.state().chat.unsaved, failure === 'save failed');
      if (next) assert.match(r.state().chat.refusal, /原问题/);
      assert.equal(r.submitted.length, 0);
    });
  }
}

test('a late known refusal never clobbers edits made during the original send', async (t) => {
  const gate = Promise.withResolvers();
  const r = admissionTest(t, () => gate.promise);
  await turn();
  const chat = r.companion.chat;
  chat.edit('原问题');
  const result = chat.send();
  await turn();
  chat.edit('新修改');
  gate.reject(createNimiError({ reasonCode: 'AGENT_BUSY' }));
  await result;
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.state().chat.text, '新修改');
  assert.equal(r.writes.at(-1).draft, '新修改');
  assert.equal(r.writes.at(-1).submission, null);
  assert.match(r.state().chat.refusal, /原问题/);
  chat.edit('新修改还在输入');
  assert.match(r.state().chat.refusal, /原问题/);
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().chat.refusal, undefined);
  assert.equal(r.state().chat.text, '新修改还在输入');
});

test('a rejected recording keeps the current draft, restores the transcript and never sends it on recall', async (t) => {
  const r = admissionTest(
    t,
    async () => {
      throw { reasonCode: 'agent-busy' };
    },
    '原文',
  );
  await turn();
  const chat = r.companion.chat;
  const signal = new AbortController();
  await chat.send('转写', signal.signal);
  assert.deepEqual(r.submitted[0].arguments[0].parts, [{ kind: 'text', text: '转写' }]);
  assert.equal(r.state().chat.text, '原文 转写');
  assert.match(r.state().chat.refusal, /追加.*草稿/);
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.writes.at(-1).draft, '原文 转写');
  assert.equal(r.writes.at(-1).submission, null);
  assert.ok(!r.writes.some((w) => w.submission && w.draft === '原文 转写'));
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  assert.equal(r.state().chat.text, '原文 转写');
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.submitted.length, 1);
});

test('a cancel before admission preserves the draft without submitting a late transcript', async (t) => {
  const r = slowDraft(t);
  const c = new AbortController();
  r.client.conversation.send = t.mock.fn();
  await turn();
  const chat = r.companion.chat;
  chat.edit('保留');
  const result = chat.send('已取消', c.signal);
  c.abort();
  r.gate.resolve();
  await result;
  assert.equal(r.client.conversation.send.mock.callCount(), 0);
  assert.equal(r.state().chat.text, '保留');
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.saved().draft, '保留');
  assert.equal(r.saved().submission, null);
});

test('cancelling a transcript while its private write outlives the app leaves no unsent receipt', async (t) => {
  const r = slowDraft(t);
  const capture = new AbortController();
  r.client.conversation.send = t.mock.fn();
  await turn();
  const sending = r.companion.chat.send('撤销录音', capture.signal);
  await turn();
  assert.equal(r.writes[0].value.submission.text, '撤销录音');
  capture.abort();
  r.lifetime.abort();
  r.gate.resolve();
  await sending;
  assert.equal(r.client.conversation.send.mock.callCount(), 0);
  assert.equal(r.saved().submission, null);
});

test('a delayed refusal for one partner never inserts voice text into a different binding', async (t) => {
  const gate = Promise.withResolvers();
  const r = admissionTest(t, () => gate.promise);
  await turn();
  const old = r.companion.chat;
  old.edit('旧问题');
  const result = old.send('旧录音', new AbortController().signal);
  await turn();
  r.client.agents.listReferences = async () => [
    { agentHandle: 'partner', agentBinding: 'agent_binding_' + 'y'.repeat(43) },
  ];
  r.switch();
  r.successor.resolve(r.next);
  await r.poll();
  r.companion.chat.edit('新伙伴的草稿');
  gate.reject({ reasonCode: 'AGENT_BUSY' });
  await result;
  assert.equal(r.state().chat.text, '新伙伴的草稿');
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.state().chat.refusal, undefined);
  assert.equal(r.submitted.length, 1);
});

for (const [label, error] of [
  ['unstructured text', Error('AGENT_BUSY: not a receipt')],
  ['inferred reason', asNimiError(Error('AI_CONFIG_NOT_FOUND: message only'))],
  ['generic code', { code: 'AGENT_BUSY' }],
  [
    'unknown outcome',
    {
      reasonCode: 'AGENT_BUSY',
      interruption: { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' },
    },
  ],
  ['unknown local', { reasonCode: 'agent-busy', details: { route: 'local', outcomeStatus: 'unknown' } }],
  ['unavailable', { reasonCode: 'AI_PROVIDER_UNAVAILABLE' }],
]) {
  test('a prior unknown still owns its request after another refusal: ' + label, async (t) => {
    let first = true;
    const r = admissionTest(t, async () => {
      if (first) throw error;
      throw { reasonCode: 'agent-busy' };
    });
    await turn();
    const chat = r.companion.chat;
    chat.edit('仅此一次');
    await assert.rejects(chat.send(), /核对/);
    assert.equal(r.state().chat.text, '');
    const id = r.submitted[0].arguments[0].requestId;
    first = false;
    await assert.rejects(chat.reconcile(false), /无法确认/);
    assert.equal(r.submitted.length, 1);
    await assert.rejects(chat.reconcile(true), /无法确认/);
    assert.equal(r.submitted.length, 2);
    assert.equal(r.submitted[1].arguments[0].requestId, id);
    assert.equal(r.state().chat.pending.requestId, id);
    assert.equal(r.writes.at(-1).submission.requestId, id);
    assert.equal(r.state().chat.refusal, undefined);
  });
}

function recordingFor(r, transcribeVoice) {
  const capture = new VoiceInput(
    {
      start: async () => ({ status: 'recording' }),
      finish: async () => ({ status: 'recorded', mimeType: 'audio/wav', bytes: Uint8Array.of(2) }),
      cancel: async () => {},
    },
    { transcribeVoice },
    { agentHandle: 'partner', conversationAnchorId: 'home' },
    () => {},
  );
  r.companion.input = capture;
  return capture;
}

test('hiding before transcription returns discards it without sending or appending', async (t) => {
  const r = admissionTest(t, async () => assert.fail('no send'), '独立草稿');
  await turn();
  const chat = r.companion.chat,
    gate = Promise.withResolvers();
  const capture = recordingFor(r, () => gate.promise);
  await capture.start();
  const result = capture.finish((text, signal) => chat.send(text, signal));
  await turn();
  r.companion.visible(false);
  gate.resolve({ text: '取消文字' });
  await result;
  r.companion.visible(true);
  assert.equal(r.state().chat.text, '独立草稿');
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.submitted.length, 0);
});

test('hiding after send preserves a refused transcript only for its original conversation', async (t) => {
  const gate = Promise.withResolvers();
  const r = admissionTest(t, () => gate.promise);
  await turn();
  const chat = r.companion.chat;
  const capture = recordingFor(r, async () => ({ text: '录音文字' }));
  await capture.start();
  const result = capture.finish((text, signal) => chat.send(text, signal));
  await turn();
  assert.equal(r.submitted.length, 1);
  r.companion.visible(false);
  gate.reject({ reasonCode: 'AI_CONFIG_NOT_FOUND' });
  await result;
  r.companion.visible(true);
  await r.poll();
  assert.equal(r.state().chat.text, '录音文字');
  assert.match(r.state().chat.refusal, /未发送.*转写.*Nimi Home/);
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.writes.at(-1).draft, '录音文字');
  assert.equal(r.writes.at(-1).submission, null);
  assert.equal(r.submitted.length, 1);
});

test('a failed preparation cannot erase a transcript or masquerade as a busy response', async (t) => {
  const r = admissionTest(t, async () => assert.fail('no send'), '原有内容');
  await turn();
  const write = r.client.storage.writeJson;
  r.client.storage.writeJson = async () => {
    throw { reasonCode: 'agent-busy' };
  };
  const chat = r.companion.chat;
  await chat.send('已转写', new AbortController().signal);
  assert.equal(r.submitted.length, 0);
  assert.equal(r.state().chat.pending, null);
  assert.equal(r.state().chat.text, '原有内容 已转写');
  assert.match(r.state().chat.refusal, /未发送.*重试保存/);
  assert.doesNotMatch(r.state().chat.refusal, /忙/);
  assert.equal(r.state().chat.unsaved, true);
  r.client.storage.writeJson = write;
  await chat.refresh();
  assert.equal(r.writes.at(-1).draft, '原有内容 已转写');
  assert.equal(r.writes.at(-1).submission, null);
  assert.equal(r.submitted.length, 0);
});

test('a transcript recovered alongside a newer draft keeps its owner and only the spoken part reached Send', async (t) => {
  const gate = Promise.withResolvers();
  const r = admissionTest(t, () => gate.promise, '原文字');
  await turn();
  const chat = r.companion.chat;
  const sending = chat.send('转写内容', new AbortController().signal);
  await turn();
  chat.edit('更新后的文字');
  gate.reject({ reasonCode: 'AGENT_BUSY' });
  await sending;
  assert.equal(r.state().chat.text, '更新后的文字 转写内容');
  assert.equal(r.writes.at(-1).draft, '更新后的文字 转写内容');
  assert.equal(r.writes.at(-1).submission, null);
  assert.deepEqual(r.submitted[0].arguments[0].parts, [{ kind: 'text', text: '转写内容' }]);
  assert.equal(r.submitted.length, 1);
});

for (const muted of [false, true]) {
  test(
    'in-place recall waits for real visibility and keeps the original chat' + (muted ? ' muted' : ''),
    async (t) => {
      const r = receiverTest(t);
      await turn();
      const { companion } = r,
        chat = companion.chat;
      chat.edit('原草稿');
      if (muted) await companion.mute(true);
      companion.visible(false);
      await turn();
      const receive = r.client.embodiment.receive;
      let wanted = true;
      r.client.embodiment.receive = async (input) => {
        const result = await receive(input);
        if (input.action === 'visible' || input.action === 'muted') wanted = false;
        return { ...result, recall: wanted && input.action === 'poll' };
      };
      const offset = r.actions.length;
      await r.poll();
      await r.poll();
      assert.deepEqual(
        r.actions.slice(offset).map((e) => e.action),
        ['poll', 'recall', 'poll'],
      );
      assert.equal(r.state().visible, false);
      companion.visible(true);
      companion.visible(true);
      await turn();
      await r.poll();
      assert.deepEqual(
        r.actions.slice(offset).map((e) => e.action),
        ['poll', 'recall', 'poll', muted ? 'muted' : 'visible', 'poll'],
      );
      assert.equal(companion.chat, chat);
      assert.equal(r.state().chat.text, '原草稿');
      assert.equal(r.state().display.displayId, 'd1');
      assert.equal(r.prepare.mock.callCount(), 1);
      assert.equal(r.first.resume.mock.callCount(), 1);
      assert.equal(r.first.dispose.mock.callCount(), 0);
    },
  );
}

test('an already visible recall reports once without restarting media or the current activity', async (t) => {
  const r = timedConversation(t);
  await turn();
  const old = r.state().display;
  const receive = r.client.embodiment.receive;
  const voice = { ...old, voiceId: 'one', voiceTurnRef: 'turn' };
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 3 });
  const gate = Promise.withResolvers();
  let recall = false;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'poll') return { ...voice, recall };
    if (input.action === 'read') return { ...voice, total: 1, data: Uint8Array.of(2) };
    const next = await receive(input);
    if (input.action === 'visible') {
      await gate.promise;
      recall = false;
    }
    return next;
  };
  await r.poll();
  assert.equal(r.playbackStart.mock.callCount(), 1);
  const offset = r.actions.length;
  recall = true;
  await r.poll();
  assert.deepEqual(r.actions.slice(offset), [{ action: 'recall' }]);
  r.companion.visible(true);
  r.companion.visible(true);
  await turn();
  await r.poll();
  gate.resolve();
  await turn();
  await r.poll();
  assert.deepEqual(r.actions.slice(offset), [{ action: 'recall' }, { action: 'visible', displayId: 'd1' }]);
  assert.equal(r.first.resume.mock.callCount(), 0);
  assert.equal(r.playbackStart.mock.callCount(), 1);
  assert.equal(r.playbackStop.mock.callCount(), 0);
  assert.equal(r.prepare.mock.callCount(), 1);
});

test('a hidden native reply cancels recall and cannot be treated as a visible surface', async (t) => {
  const r = receiverTest(t);
  await turn();
  r.companion.visible(false);
  await turn();
  const offset = r.actions.length;
  const receive = r.client.embodiment.receive;
  r.client.embodiment.receive = async (input) => ({
    ...(await receive(input)),
    recall: input.action === 'poll',
  });
  await r.poll();
  r.companion.visible(false);
  await turn();
  assert.deepEqual(
    r.actions.slice(offset).map((e) => e.action),
    ['poll', 'recall', 'hidden'],
  );
  assert.equal(r.first.resume.mock.callCount(), 0);
});

test('voice validation may observe a recall but a stale poll cannot undo a newer hide', async (t) => {
  const r = timedConversation(t);
  await turn();
  const voice = { ...r.state().display, voiceId: 'one', voiceTurnRef: 'turn' };
  const receive = r.client.embodiment.receive;
  const late = Promise.withResolvers();
  globalThis.AudioContext.prototype.decodeAudioData = async () => ({ duration: 3 });
  let polls = 0;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'poll') {
      polls++;
      if (polls === 3) return late.promise;
      return { ...voice, recall: polls === 2 };
    }
    if (input.action === 'read') return { ...voice, total: 1, data: Uint8Array.of(2) };
    return receive(input);
  };
  const offset = r.actions.length;
  await r.poll();
  assert.deepEqual(r.actions.slice(offset), [{ action: 'recall' }]);
  r.companion.visible(true);
  await turn();
  assert.equal(r.playbackStart.mock.callCount(), 1);
  await r.poll();
  r.companion.visible(false);
  await turn();
  late.resolve({ ...voice, recall: true });
  await turn();
  assert.deepEqual(
    r.actions.slice(offset).map((e) => e.action),
    ['recall', 'visible', 'hidden'],
  );
  assert.equal(r.playbackStop.mock.callCount(), 1);
  assert.equal(r.state().visible, false);
});

test('a stale recall for the wrong conversation cannot wake the panel', async (t) => {
  const r = receiverTest(t);
  await turn();
  const original = r.state().display;
  const receive = r.client.embodiment.receive;
  const offset = r.actions.length;
  r.client.embodiment.receive = async (input) =>
    input.action === 'poll' ? { ...original, conversationAnchorId: 'other', recall: true } : receive(input);
  await r.poll();
  assert.equal(
    r.actions.slice(offset).some((row) => row.action === 'recall'),
    false,
  );
  assert.equal(r.state().display, undefined);
});
test('a recalled partner does not receive a previous voice ticket after being hidden', async (t) => {
  const r = timedConversation(t);
  await turn();
  const voice = { ...r.state().display, voiceId: 'old', voiceTurnRef: 'turn' };
  const receive = r.client.embodiment.receive;
  let wanted = true;
  r.client.embodiment.receive = async (input) => {
    if (input.action === 'poll') return { ...voice, recall: wanted };
    if (input.action === 'visible') wanted = false;
    return receive(input);
  };
  r.companion.visible(false);
  await turn();
  await r.poll();
  r.companion.visible(true);
  await turn();
  await r.poll();
  assert.equal(r.playbackStart.mock.callCount(), 0);
  assert.equal(
    r.actions.some((row) => row.action === 'read' && row.material === 'voice'),
    false,
  );
});

test('a timed-out native recall does not swallow the next explicit request', async (t) => {
  const r = receiverTest(t);
  await turn();
  const original = r.state().display;
  const receive = r.client.embodiment.receive;
  let wanted = true;
  r.client.embodiment.receive = async (input) =>
    input.action === 'poll' ? { ...original, recall: wanted } : receive(input);
  const offset = r.actions.length;
  await r.poll();
  await r.poll();
  wanted = false;
  await r.poll();
  wanted = true;
  await r.poll();
  assert.deepEqual(r.actions.slice(offset), [{ action: 'recall' }, { action: 'recall' }]);
});

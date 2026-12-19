import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceInput } from '../src/capture.ts';
import { observeAppearance } from '../src/appearance.ts';
import { material, SpeechOrder } from '../src/display.ts';
import { companionBounds } from '../src-electron/placement.ts';
import { Conversation } from '../src/conversation.ts';
import { VoiceOutput } from '../src/audio.ts';

const scope = { agentHandle: 'agent-a', conversationAnchorId: 'a' };
const active = {
  ...scope,
  displayId: 'first',
  revision: '2',
  state: 'active',
  voiceId: 'v1',
  autoplay: true,
  canPlay: true,
  quiet: false,
};

test('stop during the transcription return prevents a new message', async () => {
  const pending = Promise.withResolvers();
  let submitted = false;
  const port = {
    start: async () => ({ status: 'recording' }),
    finish: async () => ({ status: 'recorded', bytes: new Uint8Array([1]), mimeType: 'audio/webm' }),
    cancel: async () => {},
  };
  const capture = new VoiceInput(
    port,
    {
      transcribeVoice: async (input, options) => {
        assert.equal(input.agentHandle, scope.agentHandle);
        pending.resolve(options.signal);
        return { text: 'never send' };
      },
    },
    scope,
    () => {},
  );
  await capture.start();
  const result = capture.finish(async () => {
    submitted = true;
  });
  const signal = await pending.promise;
  await capture.cancel();
  await result;
  assert.equal(signal.aborted, true);
  assert.equal(submitted, false);
});

test('snapshot high water and sequence gaps do not replay listening', async () => {
  const invocations = [];
  const controller = new AbortController();
  const actor = {
    play: () => invocations.push('played'),
    setPosture: () => {},
    setEmotion: (name) => invocations.push(name),
  };
  const client = {
    snapshot: async () => ({ sequence: '8', emotion: { name: 'happy' }, activity: { name: 'listening' } }),
    subscribe: async ({ afterSequence }) => {
      assert.equal(afterSequence, '8');
      return {
        async *[Symbol.asyncIterator]() {
          for (const sequence of ['8', '12', '9', '12'])
            yield { sequence, kind: 'activity', payload: { name: 'listening' } };
          controller.abort();
        },
        cancel: async () => {},
      };
    },
  };
  await observeAppearance(client, scope, actor, controller.signal, () => {});
  assert.deepEqual(invocations, ['happy', 'played']);
});

test('stop overlap, late returns and silent observations cannot revive audio', async () => {
  const order = new SpeechOrder();
  assert.equal(order.observe(active, false).play, false);
  assert.equal(order.observe(active, true).play, false);
  assert.equal(order.observe({ ...active, voiceId: 'v2', quiet: true }, true).play, false);
  assert.equal(order.observe({ ...active, voiceId: 'v2' }, true).play, false);
  assert.equal(order.observe({ ...active, voiceId: 'v3' }, true).play, true);
  assert.equal(order.observe(active, true).play, false);
  const old = Promise.withResolvers();
  const played = [];
  globalThis.AudioContext = class {
    state = 'running';
    createAnalyser() {
      return { connect() {}, disconnect() {} };
    }
    async decodeAudioData(buffer) {
      return new Uint8Array(buffer)[0];
    }
    createBufferSource() {
      return {
        connect() {},
        start() {
          played.push(this.buffer);
        },
        stop() {},
        disconnect() {},
      };
    }
  };
  try {
    const player = new VoiceOutput(() => {});
    const first = player.play(
      false,
      () => old.promise,
      async () => true,
    );
    await player.play(
      false,
      async () => Uint8Array.of(10),
      async () => true,
    );
    old.resolve(Uint8Array.of(9));
    await first;
    const confirm = Promise.withResolvers();
    const late = player.play(
      false,
      async () => Uint8Array.of(11),
      () => confirm.promise,
    );
    await Promise.resolve();
    player.stop();
    confirm.resolve(true);
    await late;
    assert.deepEqual(played, [10]);
  } finally {
    delete globalThis.AudioContext;
  }
});

test('works cannot be assembled across revisions or reissued after revocation', async () => {
  const signal = new AbortController();
  const client = {
    receive: async ({ offset }) => ({
      ...active,
      revision: offset ? '3' : '2',
      data: Uint8Array.of(1),
      total: 2,
    }),
  };
  await assert.rejects(material(client, active, 'body', signal.signal), /更换/);
  await assert.rejects(
    material(
      { receive: async () => ({ ...active, data: new Uint8Array(0), total: 2 }) },
      active,
      'body',
      signal.signal,
    ),
    /完整/,
  );
  const read = material(client, active, 'voice', signal.signal);
  signal.abort();
  await assert.rejects(read, { name: 'AbortError' });
});

test('negative coordinates survive scaling, removed monitors restore the whole window', () => {
  const left = { x: -1800, y: 0, width: 1800, height: 1080 };
  const old = { x: -990, y: 85, width: 410, height: 680 };
  assert.equal(companionBounds(old, left, 1.3).x, -1051);
  assert.deepEqual(companionBounds(old, { x: 0, y: 25, width: 1024, height: 600 }, 1), {
    x: 0,
    y: 25,
    width: 410,
    height: 600,
  });
});

test('lost acknowledgement is checked by the original sender without sending again', async () => {
  const submitted = [];
  const interrupted = [];
  let completion = Promise.withResolvers();
  let stored = { version: 1, draft: '', submission: null };
  const snapshot = () => ({
    ...scope,
    throughSequence: '2',
    turns: submitted.map((row) => ({ turnId: 'first', requestId: row.requestId })),
    state: { textTurnId: 'second' },
    messages: [],
    voices: [],
    actions: [],
  });
  const client = {
    agents: { listReferences: async () => [{ ...scope, agentBinding: 'agent_binding_' + 'A'.repeat(43) }] },
    storage: {
      readJson: async () => ({ value: stored }),
      writeJson: async (_, value) => {
        stored = value;
        return { value };
      },
    },
    conversation: {
      open: async () => scope,
      snapshot: async () => snapshot(),
      subscribe: async () => ({
        async *[Symbol.asyncIterator]() {
          await completion.promise;
        },
        cancel: async () => completion.resolve(),
      }),
      send: async (input) => {
        submitted.push(input);
        throw new Error('Lost response');
      },
      interruptTurn: async (input) => interrupted.push(input),
    },
  };
  let state;
  const owner = { writes: new Map(), unsaved: new Map(), isCurrent: () => true };
  const openView = () =>
    new Conversation(
      client,
      scope,
      () => true,
      (view) => (state = view),
      owner,
    );
  let chat = openView();
  await chat.open();
  await new Promise((resolve) => setImmediate(resolve));
  chat.edit('hello');
  await assert.rejects(chat.send(), /核对/);
  assert.equal(state.pending.requestId, submitted[0].requestId);
  chat.close();
  await new Promise((resolve) => setImmediate(resolve));
  completion = Promise.withResolvers();
  chat = openView();
  await chat.open();
  await chat.refresh();
  assert.equal(state.pending.requestId, submitted[0].requestId);
  assert.equal(submitted.length, 1);
  await chat.reconcile(false);
  assert.equal(submitted.length, 1);
  assert.equal(stored.submission, null);
  await assert.rejects(chat.interrupt('first'), /已结束/);
  await chat.interrupt('second');
  assert.deepEqual(interrupted, [{ ...scope, expectedTurnId: 'second' }]);
  chat.close();
});

test('file transcription stages text without capturing the microphone or committing a turn', async () => {
  const changes = [];
  const drafts = [];
  const request = [];
  const capture = new VoiceInput(
    { start: () => assert.fail('No microphone for audio files'), cancel: async () => {} },
    {
      transcribeVoice: async (input) => {
        request.push(input);
        return { text: '  海边  ' };
      },
    },
    scope,
    (state) => changes.push(state),
  );
  const file = new File([new Uint8Array([3, 7])], 'clip.wav', { type: 'audio/wav' });
  await capture.file(file, (text) => drafts.push(text));
  assert.deepEqual(changes, ['transcribing', 'idle']);
  assert.deepEqual(drafts, ['海边']);
  assert.equal(request.length, 1);
  assert.equal(request[0].mimeType, 'audio/wav');
  assert.equal(request[0].conversationAnchorId, scope.conversationAnchorId);
  await assert.rejects(
    capture.file(new File(['x'], 'note.txt', { type: 'text/plain' }), () => {}),
    /6 MiB/,
  );
  assert.equal(request.length, 1);
});

test('cancel while reading a file suppresses upload and late edits', async () => {
  let requested = false;
  const capture = new VoiceInput(
    { cancel: async () => {} },
    {
      transcribeVoice: async () => {
        requested = true;
        return { text: 'late' };
      },
    },
    scope,
    () => {},
  );
  const reading = capture.file(new File(['data'], 'clip.wav', { type: 'audio/wav' }), () =>
    assert.fail('stale draft'),
  );
  await capture.cancel();
  await reading;
  assert.equal(requested, false);
});

test('a rate-limited transcription leaves the draft intact and permits a new user choice', async () => {
  const states = [];
  const capture = new VoiceInput(
    { cancel: async () => {} },
    {
      transcribeVoice: async () => {
        throw Error('ai-provider-rate-limited');
      },
    },
    scope,
    (mode) => states.push(mode),
  );
  const file = new File(['data'], 'clip.wav', { type: 'audio/wav' });
  await assert.rejects(
    capture.file(file, () => assert.fail('no append on error')),
    /限流，未添加文字或发送消息/,
  );
  assert.deepEqual(states, ['transcribing', 'idle']);
});

test('a suspended playback write cannot outlive its exact track or affect a new one', async (t) => {
  const wake = Promise.withResolvers();
  const started = [];
  const playing = [];
  let context;
  globalThis.AudioContext = class {
    state = 'suspended';
    currentTime = 0;
    constructor() {
      context = this;
    }
    async resume() {
      await wake.promise;
    }
    createAnalyser() {
      return { connect() {}, disconnect() {}, getFloatTimeDomainData: (samples) => samples.fill(0.1) };
    }
    createBuffer() {
      return { duration: 0.02, getChannelData: () => new Float32Array(480) };
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start() {
          started.push(this);
        },
        stop() {
          assert.fail('the newer track must drain normally');
        },
      };
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
  });
  const voice = new VoiceOutput((value) => playing.push(value));
  const port = voice.realtime();
  const frame = {
    format: {
      codec: 'pcm-s16le',
      sampleRateHz: 24000,
      channelCount: 1,
      frameDurationMs: 20,
      maximumFrameBytes: 960,
    },
    frame: new Uint8Array(960),
    frameSequence: '1',
  };
  const old = port.writeAudioFrame({ ...frame, outputTrackId: 'old' });
  assert.equal(voice.mouth(), undefined);
  await port.interruptOutputTrack({ outputTrackId: 'old' });
  context.state = 'running';
  await port.writeAudioFrame({ ...frame, outputTrackId: 'new' });
  wake.resolve();
  await old;
  await port.interruptOutputTrack({ outputTrackId: 'old' });
  assert.equal(started.length, 1);
  assert.deepEqual(playing, [true]);
  assert.ok(voice.mouth() > 0);
  const drained = port.finishOutputTrack({ outputTrackId: 'new', lifecycle: 'completed' });
  started[0].onended();
  await drained;
  assert.equal(voice.mouth(), undefined);
  assert.deepEqual(playing, [true, false]);
  await port.close();
});

test('device interruption discards the recording without transcribing or submitting', async (t) => {
  const states = [];
  const start = t.mock.fn(async () => ({ status: 'recording' }));
  const finish = t.mock.fn(async () => ({
    status: 'unavailable',
    reasonCode: 'MICROPHONE_UNAVAILABLE',
    message: 'private',
  }));
  const transcribeVoice = t.mock.fn();
  const capture = new VoiceInput(
    { start, finish, cancel: async () => {} },
    { transcribeVoice },
    scope,
    (state) => states.push(state),
  );
  const send = t.mock.fn();
  await capture.start();
  await assert.rejects(capture.finish(send), /中断.*丢弃.*重新录/);
  await capture.finish(send);
  assert.equal(states.at(-1), 'idle');
  assert.equal(start.mock.callCount(), 1);
  assert.equal(finish.mock.callCount(), 1);
  assert.equal(transcribeVoice.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
});

const interrupted = { status: 'unavailable', reasonCode: 'MICROPHONE_UNAVAILABLE', message: 'private' };

test('an unexpected stop immediately retires just its own recording', async (t) => {
  const notify = t.mock.fn();
  const listeners = [];
  const start = t.mock.fn(async (onInterrupted) => {
    listeners.push(onInterrupted);
    return { status: 'recording' };
  });
  const finish = t.mock.fn();
  const cancel = t.mock.fn(async () => {});
  const transcribeVoice = t.mock.fn();
  const send = t.mock.fn();
  const input = new VoiceInput({ start, finish, cancel }, { transcribeVoice }, scope, notify);
  await input.start();
  await input.cancel();
  await input.start();
  listeners[0](interrupted);
  assert.equal(notify.mock.calls.at(-1).arguments[0], 'recording');
  listeners[1](interrupted);
  const [state, error] = notify.mock.calls.at(-1).arguments;
  assert.equal(state, 'idle');
  assert.match(error.message, /中断.*丢弃.*重新录/);
  assert.doesNotMatch(error.message, /private/);
  const count = notify.mock.callCount();
  listeners[1](interrupted);
  await input.finish(send);
  assert.equal(notify.mock.callCount(), count);
  assert.equal(start.mock.callCount(), 2);
  assert.equal(finish.mock.callCount(), 0);
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(transcribeVoice.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
});

test('a capture ending before start continuation cannot be resurrected by its ready result', async (t) => {
  const notify = t.mock.fn();
  const start = async (onInterrupted) => {
    onInterrupted(interrupted);
    return { status: 'recording' };
  };
  const input = new VoiceInput({ start }, {}, scope, notify);
  await input.start();
  assert.deepEqual(
    notify.mock.calls.map((c) => c.arguments[0]),
    ['requesting', 'idle'],
  );
  assert.match(notify.mock.calls.at(-1).arguments[1].message, /中断/);
});

test('explicit finish owns the clip even if an old interruption callback arrives during finalization', async (t) => {
  let listener;
  const result = Promise.withResolvers();
  const states = [];
  const port = {
    start: async (onInterrupted) => {
      listener = onInterrupted;
      return { status: 'recording' };
    },
    finish: t.mock.fn(() => result.promise),
  };
  const transcribeVoice = t.mock.fn(async () => ({ text: '新的录音' }));
  const send = t.mock.fn(async () => {});
  const input = new VoiceInput(port, { transcribeVoice }, scope, (state, issue) =>
    states.push({ state, issue }),
  );
  await input.start();
  const completion = input.finish(send);
  listener(interrupted);
  assert.equal(states.at(-1).state, 'transcribing');
  result.resolve({ status: 'recorded', mimeType: 'audio/webm', bytes: Uint8Array.of(1, 2) });
  await completion;
  listener(interrupted);
  assert.equal(states.at(-1).state, 'idle');
  assert.ok(states.every((state) => !state.issue));
  assert.equal(port.finish.mock.callCount(), 1);
  assert.equal(transcribeVoice.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(send.mock.calls[0].arguments[0], '新的录音');
});

test('only started output owns the mouth, including silence and gaps before realtime completion', async (t) => {
  const sources = [];
  let level = 0;
  globalThis.AudioContext = class {
    state = 'running';
    currentTime = 0;
    createAnalyser() {
      return {
        connect() {},
        disconnect() {},
        getFloatTimeDomainData(data) {
          data.fill(level);
        },
      };
    }
    createBuffer() {
      return { duration: 0.02, getChannelData: () => new Float32Array(480) };
    }
    async decodeAudioData() {
      return { duration: 1 };
    }
    createBufferSource() {
      const source = { start() {}, connect() {}, disconnect() {}, stop() {} };
      sources.push(source);
      return source;
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
  });
  const voice = new VoiceOutput(() => {});
  const waiting = Promise.withResolvers();
  const read = voice.play(
    true,
    () => waiting.promise,
    async () => true,
  );
  assert.equal(voice.mouth(), undefined);
  waiting.resolve(Uint8Array.of(1));
  await read;
  assert.equal(voice.mouth(), 0);
  level = 0.1;
  assert.ok(voice.mouth() > 0.5);
  sources.at(-1).onended();
  assert.equal(voice.mouth(), undefined);
  const port = voice.realtime();
  const input = {
    outputTrackId: 'out',
    frameSequence: '1',
    frame: new Uint8Array(960),
    format: { channelCount: 1, sampleRateHz: 24000, maximumFrameBytes: 960 },
  };
  await port.writeAudioFrame(input);
  assert.ok(voice.mouth() > 0.5);
  sources.at(-1).onended();
  assert.equal(voice.mouth(), 0);
  await port.writeAudioFrame({ ...input, frameSequence: '2' });
  assert.ok(voice.mouth() > 0.5);
  const draining = port.finishOutputTrack({ outputTrackId: 'out', lifecycle: 'completed' });
  assert.ok(voice.mouth() > 0.5);
  sources.at(-1).onended();
  await draining;
  assert.equal(voice.mouth(), undefined);
  await port.writeAudioFrame({ ...input, outputTrackId: 'new' });
  await port.interruptOutputTrack({ outputTrackId: 'new' });
  assert.equal(voice.mouth(), undefined);
});

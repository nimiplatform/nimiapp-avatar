import test from 'node:test';
import assert from 'node:assert/strict';
import { Call } from '../src/call.ts';
import { VoiceOutput } from '../src/audio.ts';

const scope = { agentHandle: 'partner', conversationAnchorId: 'anchor' };
const control = {
  realtimeSessionId: 'call',
  channelId: 'spoken',
  generation: '2',
  backpressure: 'normal',
  lifecycle: 'ready',
};
const accepted = { ack: { ok: true, reasonCode: '', actionHint: '' }, control };
const closed = { ...accepted, control: { ...control, lifecycle: 'closed' } };
const format = {
  codec: 'pcm-s16le',
  sampleRateHz: 16000,
  channelCount: 1,
  frameDurationMs: 20,
  maximumFrameBytes: 640,
};
const opened = {
  ...control,
  conversationAnchorId: scope.conversationAnchorId,
  negotiatedInputAudio: format,
  negotiatedOutputAudio: format,
  control,
};
const tick = () => new Promise((done) => setImmediate(done));

test('closing a pending call releases its eventual scope without opening the mic or submitting input', async (t) => {
  const pending = Promise.withResolvers();
  const subscribe = t.mock.fn();
  const appendInput = t.mock.fn();
  const close = t.mock.fn(async () => closed);
  const call = new Call(
    { agentRealtime: { open: () => pending.promise, subscribe, appendInput, close } },
    scope,
    new VoiceOutput(() => {}),
    () => {},
    () => {},
  );
  const start = call.start().catch((error) => error);
  const stop = call.close();
  await tick();
  pending.resolve(opened);
  await Promise.all([start, stop]);
  assert.equal(subscribe.mock.callCount(), 0);
  assert.equal(appendInput.mock.callCount(), 0);
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(close.mock.calls[0].arguments[0], {
    agentHandle: scope.agentHandle,
    realtimeSessionId: 'call',
    generation: '2',
  });
});

test('real-time interruption names the original output and retries a failed close on the same session', async (t) => {
  const pending = Promise.withResolvers();
  const appendInput = t.mock.fn();
  const interruptOutput = t.mock.fn(async () => accepted);
  const close = t.mock.fn(async () => closed);
  close.mock.mockImplementationOnce(async () => {
    throw Error('unconfirmed');
  });
  const subtitles = [];
  let state;
  const subscribe = async () => ({
    async *[Symbol.asyncIterator]() {
      yield {
        control,
        event: {
          type: 'output-track',
          outputTrackId: 'o1',
          requestId: 'r1',
          lifecycle: 'active',
          reasonCode: '',
        },
      };
      yield {
        control,
        event: { type: 'text-output', outputTrackId: 'o1', requestId: 'r1', text: 'hello', final: true },
      };
      await pending.promise;
    },
    cancel: async () => pending.resolve(),
  });
  const call = new Call(
    { agentRealtime: { open: async () => opened, subscribe, appendInput, interruptOutput, close } },
    scope,
    new VoiceOutput(() => {}),
    (value) => {
      state = value;
    },
    (caption) => subtitles.push(caption),
  );
  await call.start();
  await tick();
  assert.deepEqual(subtitles, ['hello']);
  assert.deepEqual(state.activeOutputTrackIds, ['o1']);
  await call.interrupt('o1');
  assert.equal(interruptOutput.mock.callCount(), 1);
  assert.deepEqual(interruptOutput.mock.calls[0].arguments[0], {
    agentHandle: scope.agentHandle,
    realtimeSessionId: 'call',
    generation: '2',
    outputTrackId: 'o1',
    interruptAgentTurn: true,
  });
  await assert.rejects(call.close(), /确认通话已结束/);
  assert.equal(state.closeUnconfirmed, true);
  await call.close();
  assert.equal(state.lifecycle, 'closed');
  assert.deepEqual(close.mock.calls[0].arguments, close.mock.calls[1].arguments);
  assert.equal(appendInput.mock.callCount(), 0);
});

const hint = 'replenish_provider_balance_or_adjust_quota';
const pasted = JSON.stringify({ reasonCode: 'AI_PROVIDER_RATE_LIMITED', actionHint: hint });
for (const [issue, reason, guidance] of [
  [
    Object.assign(Error('private'), { reasonCode: 'ai-provider-unavailable' }),
    'ai-provider-unavailable',
    /服务暂不可用/,
  ],
  [
    Object.assign(Error('private'), { reasonCode: 'ai-media-option-unsupported' }),
    'ai-media-option-unsupported',
    /语音选项不受支持/,
  ],
  [
    Object.assign(Error('private'), { reasonCode: 'ai-provider-rate-limited', actionHint: hint }),
    'ai-provider-rate-limited',
    /额度不足/,
  ],
  [
    Object.assign(Error(pasted), { reasonCode: 'ai-provider-rate-limited', code: 'resource-exhausted' }),
    'ai-provider-rate-limited',
    /限流.*稍后/,
  ],
  [Error(pasted), 'KIT_AGENT_REALTIME_RUNTIME_FAILED', /实时通话遇到问题/],
]) {
  test(`after admission, ${reason} uses structured fields for ${guidance}`, async (t) => {
    const appendInput = t.mock.fn();
    const session = {
      open: async () => opened,
      subscribe: async () => {
        throw issue;
      },
      appendInput,
      close: async () => closed,
    };
    const call = new Call(
      { agentRealtime: session },
      scope,
      new VoiceOutput(() => {}),
      () => {},
      () => {},
    );
    await assert.rejects(call.start(), (error) => {
      assert.equal(error.reasonCode, reason);
      assert.match(error.message, guidance);
      assert.doesNotMatch(
        error.message,
        /未开始收音|手动轮次|ai-provider-unavailable|ai-media-option-unsupported/,
      );
      return true;
    });
    assert.equal(appendInput.mock.callCount(), 0);
  });
}

test('manual admission preserves the original reason and ignores unrelated structured failures', async () => {
  const startWith = async (issue) => {
    const call = new Call(
      {
        agentRealtime: {
          open: async () => {
            throw issue;
          },
        },
      },
      scope,
      new VoiceOutput(() => {}),
      () => {},
      () => {},
    );
    return call.start();
  };
  await assert.rejects(
    startWith(
      Object.assign(Error('Unavailable model option'), { reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED' }),
    ),
    {
      reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED',
      message: /手动轮次/,
      retryable: false,
    },
  );
  await assert.rejects(
    startWith(Object.assign(Error('upstream issue'), { reasonCode: 'AI_PROVIDER_UNAVAILABLE' })),
    {
      reasonCode: 'AI_PROVIDER_UNAVAILABLE',
      message: /服务暂不可用.*未开始收音/,
      retryable: false,
    },
  );
  for (const issue of [
    Error('ai-provider-unavailable'),
    Error('ai-media-option-unsupported'),
    Error('AI_PROVIDER_AUTH_FAILED: private'),
    Error(pasted),
    Object.assign(Error('private'), { actionHint: hint, code: 'AI_PROVIDER_RATE_LIMITED' }),
    Object.assign(Error('private'), { details: pasted }),
  ]) {
    await assert.rejects(startWith(issue), {
      reasonCode: 'KIT_AGENT_REALTIME_RUNTIME_FAILED',
      message: /未能建立通话.*未开始收音/,
      retryable: false,
    });
  }
  await assert.rejects(
    startWith(Object.assign(Error(pasted), { reasonCode: 'ai-provider-rate-limited' })),
    {
      reasonCode: 'ai-provider-rate-limited',
      message: /限流.*稍后/,
    },
  );
  await assert.rejects(
    startWith(
      Object.assign(Error('ai-media-option-unsupported'), { reasonCode: 'local-app-access-denied' }),
    ),
    {
      reasonCode: 'local-app-access-denied',
      message: /权限/,
    },
  );
});

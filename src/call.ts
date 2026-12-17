import {
  createBrowserAgentRealtimeHostMediaPort,
  createNimiAgentRealtimeSession,
  type NimiAgentRealtimeSession,
  type NimiAgentRealtimeSessionState,
} from '@nimiplatform/kit/features/agent-realtime';
import type { LocalAppConversationScope } from '@nimiplatform/kit/features/chat/headless';
import type { NimiAppRuntimeClient, NimiLocalAppClient } from '@nimiplatform/sdk/app';
import { createNimiError, extractNimiErrorFields, ReasonCode } from '@nimiplatform/sdk/types';
import type { VoiceOutput } from './audio.ts';

function nativeClient(client: NimiAppRuntimeClient): client is NimiLocalAppClient {
  return 'agentRealtime' in client;
}

export function callStatus(
  state: NimiAgentRealtimeSessionState,
  caption: string,
  remainingSeconds?: number,
) {
  if (state.lifecycle === 'closing') {
    return remainingSeconds === 0 ? '时间已到，正在确认通话结束…' : '正在确认通话结束…';
  }
  const code = state.error?.reasonCode;
  let issue = state.error?.message;
  if (code === 'KIT_AGENT_REALTIME_MICROPHONE_DEVICE_LOST')
    issue = '麦克风已断开，本次收音未提交。请检查设备后重新通话。';
  if (code === 'KIT_AGENT_REALTIME_CAPTURE_OVERRUN') issue = '收音处理跟不上，本次收音未提交。请重新通话。';
  if (code === 'KIT_AGENT_REALTIME_INPUT_BLOCKED' && state.lifecycle === 'failed')
    issue = '通话无法接收更多语音，本次收音未提交。';
  if (state.closeUnconfirmed) {
    return '未确认通话已结束，可能仍在计费。请重试关闭，或在 Nimi Home 停止此应用。';
  }
  if (issue) return issue;
  if (state.lifecycle === 'closed') return '通话已结束';
  if (state.lifecycle === 'idle' || state.lifecycle === 'opening') return '正在连接…';
  return caption || (state.capture === 'active' ? '正在收音…' : '实时通话');
}

export class Call {
  #session: NimiAgentRealtimeSession;
  #retired = false;
  #deadline = Infinity;
  #tick?: ReturnType<typeof setTimeout>;

  get state() {
    return this.#session.getState();
  }

  get retired() {
    return this.#retired;
  }

  get #active() {
    return !this.#retired && performance.now() < this.#deadline;
  }

  // The deadline belongs to this call, including time waiting for Open.
  // Recompute from the clock so a delayed tick cannot extend the next interval.
  countDown(deadline: number, update: (remainingSeconds: number) => void) {
    this.#deadline = deadline;
    const tick = () => {
      if (this.#retired) return;
      const remaining = Math.max(0, deadline - performance.now());
      const seconds = Math.ceil(remaining / 1000);
      update(seconds);
      if (seconds > 0 && !this.#retired)
        this.#tick = setTimeout(tick, Math.ceil(remaining - (seconds - 1) * 1000));
    };
    tick();
  }

  constructor(
    client: NimiAppRuntimeClient,
    scope: LocalAppConversationScope,
    voice: VoiceOutput,
    change: (state: NimiAgentRealtimeSessionState) => void,
    caption: (value: string) => void,
  ) {
    if (!nativeClient(client)) throw new Error('当前会话没有实时通话权限');
    const { microphone } = createBrowserAgentRealtimeHostMediaPort();
    this.#session = createNimiAgentRealtimeSession({
      ...scope,
      agentRealtime: {
        ...client.agentRealtime,
        // Only a rejected Open guarantees that this call has not started capture.
        open: async (request) => {
          try {
            return await client.agentRealtime.open(request);
          } catch (cause) {
            const fields = extractNimiErrorFields(cause);
            const reason = fields.reasonCode || fields.code || fields.message;
            let message: string;
            if (reason === 'ai-provider-unavailable' || reason === ReasonCode.AI_PROVIDER_UNAVAILABLE) {
              message =
                '实时语音服务暂不可用，未开始收音。请先在 Nimi Home 检查连接和所选实时语音模型是否可用。';
            } else if (
              request.turnDetection === 'manual' &&
              (reason === 'ai-media-option-unsupported' ||
                reason === ReasonCode.AI_MEDIA_OPTION_UNSUPPORTED)
            ) {
              message =
                '当前模型不支持伙伴通话所需的轮次控制。请在 Nimi Home 的伙伴模型设置中选择支持手动轮次的实时语音模型。';
            } else {
              throw cause;
            }
            throw createNimiError({
              ...fields,
              reasonCode: reason,
              message,
              retryable: false,
              cause,
            });
          }
        },
      },
      inputAudio: {
        codec: 'pcm-s16le',
        sampleRateHz: 16000,
        channelCount: 1,
        frameDurationMs: 20,
        maximumFrameBytes: 640,
      },
      turnDetection: 'manual',
      host: { microphone, playback: voice.realtime() },
    });
    this.#session.subscribeState((state) => {
      if (state.lifecycle === 'closed' || state.lifecycle === 'failed' || state.lifecycle === 'closing')
        clearTimeout(this.#tick);
      change(state);
    });
    const partial = new Map<string, string>();
    this.#session.subscribeEvents((event) => {
      if (this.#retired) return;
      if (event.type === 'transcript') caption('我 · ' + event.text);
      if (event.type === 'text-output') {
        const text = event.final ? event.text : (partial.get(event.outputTrackId) ?? '') + event.text;
        if (event.final) partial.delete(event.outputTrackId);
        else partial.set(event.outputTrackId, text);
        caption(text);
      }
    });
  }

  async start() {
    if (!this.#active) return;
    await this.#session.open();
    if (this.#active) await this.#session.requestCapture();
  }
  // Only the issuing call can surface an input failure. A late reply
  // after hangup must not report an error on its replacement.
  async #runControl(operation: () => Promise<unknown>) {
    if (!this.#active) return;
    try {
      await operation();
    } catch (error) {
      if (!this.#retired) throw error;
    }
  }

  speak() {
    return this.#runControl(() =>
      this.state.capture === 'active' ? this.#session.stopCapture() : this.#session.requestCapture(),
    );
  }
  interrupt(outputTrackId: string) {
    return this.#runControl(() =>
      this.#session.interruptOutput({ outputTrackId, interruptAgentTurn: true }),
    );
  }
  async close() {
    this.#retired = true;
    clearTimeout(this.#tick);
    await this.#session.close();
  }
}

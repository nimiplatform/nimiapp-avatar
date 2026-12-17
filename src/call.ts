import {
  createBrowserAgentRealtimeHostMediaPort,
  createNimiAgentRealtimeSession,
  type NimiAgentRealtimeSession,
  type NimiAgentRealtimeSessionState,
} from '@nimiplatform/kit/features/agent-realtime';
import type { LocalAppConversationScope } from '@nimiplatform/kit/features/chat/headless';
import type { NimiAppRuntimeClient, NimiLocalAppClient } from '@nimiplatform/sdk/app';
import { createNimiError, isNimiError, type NimiError } from '@nimiplatform/sdk/types';
import type { VoiceOutput } from './audio.ts';

function nativeClient(client: NimiAppRuntimeClient): client is NimiLocalAppClient {
  return 'agentRealtime' in client;
}

const quotaHint = 'replenish_provider_balance_or_adjust_quota';

// Admission, live input and hangup may return the same public code. Never
// put transport text, provider details, or credentials into the call panel.
function callFailure(cause: unknown, phase: 'open' | 'live' | 'close'): NimiError {
  // Kit wraps post-admission failures with asNimiError, which may infer fields
  // from message text. Read the original bridge fields as a pair instead.
  const wrapped = phase !== 'open' && isNimiError(cause) ? cause : undefined;
  const source = wrapped?.cause ?? cause;
  const fields = source && typeof source === 'object' ? source : {};
  const reasonCode =
    'reasonCode' in fields && typeof fields.reasonCode === 'string' && fields.reasonCode
      ? fields.reasonCode
      : wrapped?.source === 'sdk' && wrapped.reasonCode.startsWith('KIT_AGENT_REALTIME_')
        ? wrapped.reasonCode
        : 'KIT_AGENT_REALTIME_RUNTIME_FAILED';
  const hint = 'actionHint' in fields ? fields.actionHint : undefined;
  const key = reasonCode.toLowerCase().replaceAll('_', '-');
  let actionHint: string | undefined;
  const opening = phase === 'open';
  const timeout = ['ai-provider-timeout', 'operation-timeout', 'timeout'].includes(key);
  let detail: string;
  if (phase === 'close') {
    detail = timeout
      ? '关闭通话超时，请检查连接并确认通话是否结束。'
      : '未能确认通话已结束，请检查 Nimi Home 的连接状态。';
  } else {
    switch (key) {
      case 'ai-provider-auth-failed':
        detail = '语音服务未通过身份验证。请在 Nimi Home 检查连接配置和模型访问权限。';
        break;
      case 'runtime-access-denied':
      case 'local-app-access-denied':
      case 'permission-denied':
        detail = '没有实时通话权限。请在 Nimi Home 检查应用和模型的访问权限。';
        break;
      case 'ai-provider-rate-limited':
        if (
          (reasonCode === 'ai-provider-rate-limited' || reasonCode === 'AI_PROVIDER_RATE_LIMITED') &&
          hint === quotaHint
        ) {
          actionHint = quotaHint;
          detail = '实时语音服务可用额度不足。请在 Nimi Home 确认所用连接，再到服务方补充余额或调整配额。';
        } else {
          if (hint === 'retry_later') actionHint = hint;
          detail = '实时语音请求受到限流。请稍后再试，或查看服务方的请求频率限制。';
        }
        break;
      case 'ai-model-not-found':
        detail = '找不到所选实时语音模型。请在 Nimi Home 的伙伴模型设置中重新选择可用模型。';
        break;
      case 'ai-provider-unavailable':
        detail = '实时语音服务暂不可用。请先在 Nimi Home 检查连接和所选实时语音模型是否可用。';
        break;
      case 'ai-realtime-session-closed':
        detail = opening ? '实时通话在连接期间已关闭。请检查 Nimi Home 的连接状态。' : '实时通话已关闭。';
        break;
      case 'ai-realtime-session-not-found':
        detail = '找不到本次实时通话。请在 Nimi Home 检查连接状态。';
        break;
      case 'ai-media-option-unsupported':
        detail = opening
          ? '当前模型不支持伙伴通话所需的轮次控制。请在 Nimi Home 的伙伴模型设置中选择支持手动轮次的实时语音模型。'
          : '当前实时语音选项不受支持。';
        break;
      case 'kit-agent-realtime-microphone-permission-denied':
        detail = '未获麦克风权限。请在系统设置中允许 Nimi Avatar 使用麦克风。';
        break;
      case 'kit-agent-realtime-microphone-unavailable':
        detail = '无法使用麦克风，请检查输入设备。';
        break;
      default:
        if (timeout)
          detail = opening
            ? '实时语音连接超时。请在 Nimi Home 检查连接和模型状态。'
            : '实时语音响应超时，请检查连接。';
        else
          detail = opening
            ? '未能建立通话。请在 Nimi Home 检查连接和实时语音模型。'
            : '实时通话遇到问题，请检查连接和音频设备。';
    }
  }
  return createNimiError({
    reasonCode,
    actionHint,
    message: opening ? detail + '未开始收音。' : detail,
    retryable: false,
  });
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
  #rejectedOpen?: NimiError;

  #issue(cause: unknown) {
    if (this.#rejectedOpen && cause === this.#rejectedOpen) return this.#rejectedOpen;
    return callFailure(cause, 'live');
  }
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
            this.#rejectedOpen = callFailure(cause, 'open');
            throw this.#rejectedOpen;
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
      if (!state.error) change(state);
      else
        change({
          ...state,
          error: state.closeUnconfirmed ? callFailure(state.error, 'close') : this.#issue(state.error),
        });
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
    try {
      await this.#session.open();
      if (this.#active) await this.#session.requestCapture();
    } catch (error) {
      throw this.#issue(error);
    }
  }
  // Only the issuing call can surface an input failure. A late reply
  // after hangup must not report an error on its replacement.
  async #runControl(operation: () => Promise<unknown>) {
    if (!this.#active) return;
    try {
      await operation();
    } catch (error) {
      if (!this.#retired) throw this.#issue(error);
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
    try {
      await this.#session.close();
    } catch (error) {
      throw callFailure(error, 'close');
    }
  }
}

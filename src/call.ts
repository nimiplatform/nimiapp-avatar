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
      case 'kit-agent-realtime-microphone-device-unavailable':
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
    retryable: phase === 'close' && isNimiError(cause) && cause.retryable,
  });
}

export type CallLimit = 0 | 10 | 45;
type TurnState =
  | 'opening'
  | 'capture'
  | 'waiting'
  | 'completed'
  | 'interrupted'
  | 'playback-stopped'
  | 'submit-rejected'
  | 'submit-unknown'
  | 'interrupt-rejected'
  | 'interrupt-unknown';

export type CallState = NimiAgentRealtimeSessionState & {
  turn: TurnState;
  caption?: { role: 'user' | 'assistant'; text: string };
  operation?: 'submit' | 'interrupt';
};

export function speechAction(state: CallState) {
  if (
    state.lifecycle !== 'ready' ||
    state.operation ||
    state.pressure === 'blocked' ||
    state.activeOutputTrackIds.length ||
    state.playback === 'unavailable'
  )
    return;
  if (state.turn === 'capture' && state.capture === 'active') return 'submit';
  if (state.capture === 'stopped' && ['completed', 'interrupted', 'playback-stopped'].includes(state.turn))
    return 'start';
}

export function callStatus(state: CallState, playing = false, remainingSeconds?: number) {
  if (state.lifecycle === 'closing') {
    return remainingSeconds === 0 ? '时间已到，正在确认通话结束…' : '正在确认通话结束…';
  }
  if (state.closeUnconfirmed) {
    return '未确认通话已结束，可能仍在计费。请重试关闭，或在 Nimi Home 停止此应用。';
  }
  const code = state.error?.reasonCode;
  if (code === 'KIT_AGENT_REALTIME_MICROPHONE_DEVICE_LOST')
    return '麦克风已断开，本次收音未提交。请检查设备后重新通话。';
  if (code === 'KIT_AGENT_REALTIME_CAPTURE_OVERRUN') return '收音处理跟不上，本次收音未提交。请重新通话。';
  if (code === 'KIT_AGENT_REALTIME_INPUT_BLOCKED' && state.lifecycle === 'failed')
    return '通话无法接收更多语音，本次收音未提交。';
  if (state.lifecycle === 'failed') return state.error?.message ?? '通话未能继续。';
  if (state.lifecycle === 'closed') return '通话已结束';
  if (state.operation === 'submit') return '正在提交这轮语音…';
  if (state.operation === 'interrupt') return '正在打断回复…';
  if (state.turn === 'submit-unknown') return '提交结果未确认。请挂断后查看对话，避免重复提交。';
  if (state.turn === 'submit-rejected') return '这轮语音未被接收，请挂断后检查连接。';
  if (state.turn === 'interrupt-unknown') return '打断结果未确认，请挂断后查看对话。';
  if (state.turn === 'interrupt-rejected') return '打断请求被拒绝，请挂断后查看对话。';
  if (state.playback === 'unavailable') return '无法播放回复，请挂断后检查音频设备。';
  if (state.error) return state.error.message;
  if (state.lifecycle === 'reconnecting') return '正在重新连接…';
  if (state.lifecycle === 'degraded' || state.pressure === 'blocked') return '连接不稳定，请稍候。';
  if (state.turn === 'opening') return '正在连接…';
  if (state.capture === 'requesting') return '正在请求麦克风权限…';
  if (playing)
    return state.turn === 'completed' ? '回复已生成，本机仍在播放。' : '正在播放回复，文字可能先于声音。';
  if (
    state.activeOutputTrackIds.length ||
    (state.turn === 'waiting' && state.caption?.role === 'assistant')
  )
    return state.turn === 'completed' ? '回复已生成，等待本机播完。' : '伙伴正在回复…';
  if (state.capture === 'active') return '正在收音，点击「说完提交」发送。';
  if (state.turn === 'waiting') return '已提交，等待伙伴回复…';
  if (state.turn === 'interrupted') return '回复已打断，可以继续说话。';
  if (state.turn === 'playback-stopped') return '已停止播放，可以继续说话。';
  if (state.turn === 'completed') return '本轮结束，可以继续说话。';
  return '正在准备收音…';
}

export class Call {
  #session: NimiAgentRealtimeSession;
  #retired = false;
  #rejectedOpen?: NimiError;
  #turn: TurnState = 'opening';
  #operation?: CallState['operation'];
  #notify: (state: CallState) => void;
  #caption?: CallState['caption'];
  #request?: string;
  #previousRequests = new Set<string>();
  #tracks = new Map<string, { text: string; final: boolean }>();
  #endedTracks = new Set<string>();
  #utterance?: string;
  #issue(cause: unknown) {
    if (this.#rejectedOpen && cause === this.#rejectedOpen) return this.#rejectedOpen;
    return callFailure(cause, 'live');
  }
  #deadline = Infinity;
  #tick?: ReturnType<typeof setTimeout>;

  get state(): CallState {
    const state = this.#session.getState();
    const error = !state.error
      ? null
      : state.closeUnconfirmed
        ? callFailure(state.error, 'close')
        : this.#issue(state.error);
    return { ...state, error, turn: this.#turn, operation: this.#operation, caption: this.#caption };
  }

  #publish() {
    this.#notify(this.state);
  }

  get retired() {
    return this.#retired;
  }

  get #active() {
    return !this.#retired && performance.now() < this.#deadline;
  }

  // The deadline belongs to this call, including time waiting for Open.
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
    change: (state: CallState) => void,
  ) {
    if (!nativeClient(client)) throw new Error('当前会话没有实时通话权限');
    this.#notify = change;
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
      host: {
        microphone: {
          beginCapture: async (input) => {
            const result = await microphone.beginCapture(input);
            if (this.#active && result.status === 'ready') this.#utterance = result.capture.utteranceId;
            return result;
          },
        },
        playback: voice.realtime(),
      },
    });
    this.#session.subscribeState((state) => {
      if (state.lifecycle === 'closed' || state.lifecycle === 'failed' || state.lifecycle === 'closing')
        clearTimeout(this.#tick);
      this.#publish();
    });
    this.#session.subscribeEvents((event) => {
      if (!this.#active) return;
      if (event.type === 'transcript' && this.#utterance === event.utteranceId) {
        this.#caption = { role: 'user', text: event.text };
        this.#publish();
        return;
      }
      if (this.#turn !== 'waiting' || this.#operation === 'interrupt') return;
      if (event.type === 'terminal') {
        // A completed turn may still have PCM queued on the device.
        if (
          event.reasonCode === 'ACTION_EXECUTED' &&
          ['ready', 'degraded', 'reconnecting'].includes(this.#session.getState().lifecycle)
        ) {
          this.#turn = 'completed';
          this.#publish();
        }
        return;
      }
      if (event.type !== 'text-output' && event.type !== 'output-track' && event.type !== 'audio-frame')
        return;
      if (this.#previousRequests.has(event.requestId)) return;
      this.#request ??= event.requestId;
      if (event.requestId !== this.#request || this.#endedTracks.has(event.outputTrackId)) return;

      // One reply can span multiple tracks. A final event replaces the text
      // of that track alone. Preserve track order across tool continuations.
      let track = this.#tracks.get(event.outputTrackId);
      if (!track) {
        track = { text: '', final: false };
        this.#tracks.set(event.outputTrackId, track);
      }
      if (event.type === 'text-output' && !track.final) {
        this.#utterance = undefined;
        track.text = event.final ? event.text : track.text + event.text;
        track.final = event.final;
        const text = Array.from(this.#tracks.values(), (value) => value.text)
          .filter(Boolean)
          .join('\n\n');
        this.#caption = { role: 'assistant', text };
        this.#publish();
      }
      if (event.type === 'output-track' && event.lifecycle !== 'active') {
        this.#endedTracks.add(event.outputTrackId);
        if (event.lifecycle === 'interrupted') {
          this.#turn = 'interrupted';
          this.#publish();
        }
      }
    });
  }

  async start() {
    if (!this.#active) return;
    try {
      await this.#session.open();
      if (this.#active) await this.#capture();
    } catch (error) {
      throw this.#issue(error);
    }
  }

  async #capture() {
    this.#turn = 'capture';
    this.#utterance = undefined;
    this.#caption = undefined;
    if (this.#request) this.#previousRequests.add(this.#request);
    this.#request = undefined;
    this.#tracks.clear();
    this.#endedTracks.clear();
    const result = await this.#session.requestCapture();
    if (this.#active && result.status !== 'started') throw result.error;
  }

  async startSpeaking() {
    if (!this.#active || speechAction(this.state) !== 'start') return;
    try {
      await this.#capture();
    } catch (error) {
      if (!this.#active) return;
      await this.close();
      throw this.#issue(error);
    }
  }

  async submit() {
    if (!this.#active || speechAction(this.state) !== 'submit') return;
    this.#operation = 'submit';
    this.#turn = 'waiting';
    this.#publish();
    try {
      const result = await this.#session.stopCapture();
      if (!result.ack.ok) this.#turn = 'submit-rejected';
    } catch {
      this.#turn = 'submit-unknown';
    } finally {
      this.#operation = undefined;
      if (this.#active) this.#publish();
    }
  }

  async interrupt(outputTrackId: string) {
    if (!this.#active || this.#operation || !this.state.activeOutputTrackIds.includes(outputTrackId))
      return;
    const playbackOnly = this.#turn === 'completed';
    this.#operation = 'interrupt';
    this.#endedTracks.add(outputTrackId);
    this.#publish();
    try {
      const result = await this.#session.interruptOutput({
        outputTrackId,
        interruptAgentTurn: !playbackOnly,
      });
      // null acknowledges only the local playback queue, not cancellation of an Agent turn.
      if (result && !result.ack.ok) this.#turn = 'interrupt-rejected';
      else this.#turn = playbackOnly || !result ? 'playback-stopped' : 'interrupted';
    } catch {
      this.#turn = 'interrupt-unknown';
    } finally {
      this.#operation = undefined;
      if (this.#active) this.#publish();
    }
  }
  async close() {
    this.#retired = true;
    this.#caption = undefined;
    this.#tracks.clear();
    clearTimeout(this.#tick);
    try {
      await this.#session.close();
    } catch (error) {
      throw callFailure(error, 'close');
    }
  }
}

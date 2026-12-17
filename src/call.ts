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

export class Call {
  #session: NimiAgentRealtimeSession;
  #retired = false;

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
        // Translate admission only. The same reason on an established session
        // or a different media operation does not identify a turn-mode issue.
        open: async (request) => {
          try {
            return await client.agentRealtime.open(request);
          } catch (cause) {
            const fields = extractNimiErrorFields(cause);
            const reason = fields.reasonCode || fields.code || fields.message;
            if (
              request.turnDetection !== 'manual' ||
              (reason !== 'ai-media-option-unsupported' &&
                reason !== ReasonCode.AI_MEDIA_OPTION_UNSUPPORTED)
            ) {
              throw cause;
            }
            throw createNimiError({
              ...fields,
              reasonCode: reason,
              message:
                '当前模型不支持伙伴通话所需的轮次控制。请在 Nimi Home 的伙伴模型设置中选择支持手动轮次的实时语音模型。',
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
    this.#session.subscribeState(change);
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
    await this.#session.open();
    if (!this.#retired) await this.#session.requestCapture();
  }
  async speak() {
    if (this.#retired) return;
    if (this.#session.getState().capture === 'active') await this.#session.stopCapture();
    else await this.#session.requestCapture();
  }
  async interrupt(outputTrackId: string) {
    if (!this.#retired) await this.#session.interruptOutput({ outputTrackId, interruptAgentTurn: true });
  }
  async close() {
    this.#retired = true;
    await this.#session.close();
  }
}

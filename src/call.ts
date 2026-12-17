import {
  createBrowserAgentRealtimeHostMediaPort,
  createNimiAgentRealtimeSession,
  type NimiAgentRealtimeSession,
  type NimiAgentRealtimeSessionState,
} from '@nimiplatform/kit/features/agent-realtime';
import type { LocalAppConversationScope } from '@nimiplatform/kit/features/chat/headless';
import type { NimiAppRuntimeClient, NimiLocalAppClient } from '@nimiplatform/sdk/app';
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
      agentRealtime: client.agentRealtime,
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

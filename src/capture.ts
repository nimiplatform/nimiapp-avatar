import type {
  AppConversationHostPort,
  LocalAppConversationScope,
} from '@nimiplatform/kit/features/chat/headless';
import type { NimiLocalAppConversationClient } from '@nimiplatform/sdk/app';

export type Recording = 'idle' | 'requesting' | 'recording' | 'transcribing';

export class VoiceInput {
  #port: AppConversationHostPort['voiceInput'];
  #client: Pick<NimiLocalAppConversationClient, 'transcribeVoice'>;
  #scope: LocalAppConversationScope;
  #changed: (state: Recording) => void;
  #operation?: AbortController;
  #state: Recording = 'idle';

  constructor(
    port: AppConversationHostPort['voiceInput'],
    client: Pick<NimiLocalAppConversationClient, 'transcribeVoice'>,
    scope: LocalAppConversationScope,
    changed: (state: Recording) => void,
  ) {
    this.#port = port;
    this.#client = client;
    this.#scope = scope;
    this.#changed = changed;
  }

  #update(state: Recording) {
    this.#state = state;
    this.#changed(state);
  }

  async start() {
    if (this.#state !== 'idle') return;
    const operation = new AbortController();
    this.#operation = operation;
    this.#update('requesting');
    try {
      const result = await this.#port.record();
      if (operation.signal.aborted) return;
      if (result.status !== 'recording') {
        throw new Error(
          result.status === 'unavailable' && result.reasonCode === 'MICROPHONE_PERMISSION_DENIED'
            ? '未获麦克风权限。请在系统隐私设置允许 Nimi Avatar 使用麦克风'
            : '无法开始录音，请检查麦克风是否可用',
        );
      }
      this.#update('recording');
    } catch (error) {
      if (operation.signal.aborted) return;
      this.#update('idle');
      throw error;
    }
  }

  async finish(send: (text: string, signal: AbortSignal) => Promise<void>) {
    const signal = this.#operation?.signal;
    if (!signal || this.#state !== 'recording') return;
    this.#update('transcribing');
    try {
      const result = await this.#port.record();
      if (signal.aborted) return;
      if (result.status !== 'recorded') throw new Error('未收到有效录音');
      const { text } = await this.#client.transcribeVoice(
        {
          ...this.#scope,
          requestId: crypto.randomUUID(),
          mimeType: result.mimeType,
          audioBytes: result.bytes,
        },
        { signal },
      );
      if (signal.aborted) return;
      if (!text.trim()) throw new Error('未识别到说话内容');
      await send(text.trim(), signal);
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      if (!signal.aborted) this.#update('idle');
    }
  }

  async cancel() {
    this.#operation?.abort();
    this.#operation = undefined;
    this.#update('idle');
    await this.#port.cancel();
  }
}

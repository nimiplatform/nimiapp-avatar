import type {
  AppConversationHostPort,
  LocalAppConversationScope,
} from '@nimiplatform/kit/features/chat/headless';
import type { NimiLocalAppConversationClient } from '@nimiplatform/sdk/app';

export type Recording = 'idle' | 'requesting' | 'recording' | 'transcribing';

export class RecordingError extends Error {}

function interruptedRecording() {
  return new RecordingError('录音中断，本次录音已丢弃。请检查麦克风权限和连接后重新录制。');
}

export class VoiceInput {
  #port: AppConversationHostPort['voiceInput'];
  #client: Pick<NimiLocalAppConversationClient, 'transcribeVoice'>;
  #scope: LocalAppConversationScope;
  #changed: (state: Recording, interruption?: RecordingError) => void;
  #operation?: AbortController;
  #state: Recording = 'idle';

  constructor(
    port: AppConversationHostPort['voiceInput'],
    client: Pick<NimiLocalAppConversationClient, 'transcribeVoice'>,
    scope: LocalAppConversationScope,
    changed: (state: Recording, interruption?: RecordingError) => void,
  ) {
    this.#port = port;
    this.#client = client;
    this.#scope = scope;
    this.#changed = changed;
  }

  #update(state: Recording, interruption?: RecordingError) {
    this.#state = state;
    this.#changed(state, interruption);
  }

  async start() {
    if (this.#state !== 'idle') return;
    const operation = new AbortController();
    this.#operation = operation;
    this.#update('requesting');
    try {
      const result = await this.#port.start(() => {
        // Cancellation, a later recording and an explicit finish own their
        // own outcomes. The Host has already discarded interrupted audio.
        if (this.#operation !== operation || operation.signal.aborted || this.#state === 'transcribing')
          return;
        this.#operation = undefined;
        operation.abort();
        this.#update('idle', interruptedRecording());
      });
      if (operation.signal.aborted) return;
      if (result.status === 'unavailable') {
        if (result.reasonCode === 'MICROPHONE_PERMISSION_DENIED')
          throw new RecordingError('未获麦克风权限。请在系统隐私设置允许 Nimi Avatar 使用麦克风。');
        if (result.reasonCode === 'MICROPHONE_DEVICE_UNAVAILABLE')
          throw new RecordingError('未检测到可用麦克风。请检查设备连接后重新录制。');
        throw new RecordingError('无法开始录音，请检查麦克风是否可用。');
      }
      this.#update('recording');
    } catch (error) {
      if (operation.signal.aborted) return;
      this.#operation = undefined;
      this.#update('idle');
      throw error;
    }
  }

  async finish(send: (text: string, signal: AbortSignal) => Promise<void>) {
    if (!this.#operation || this.#state !== 'recording') return;
    await this.#transcribe(
      this.#operation.signal,
      async () => {
        const result = await this.#port.finish();
        if (result.status === 'unavailable' && result.reasonCode === 'MICROPHONE_UNAVAILABLE')
          throw interruptedRecording();
        if (result.status !== 'recorded') throw new RecordingError('未收到有效录音，请重新录制。');
        return result;
      },
      send,
    );
  }

  async file(file: File, append: (text: string) => void) {
    if (this.#state !== 'idle') return;
    if (!file.type.startsWith('audio/') || !file.size || file.size > 6 * 1024 * 1024) {
      throw new Error('请选择不超过 6 MiB 的录音文件');
    }
    this.#operation = new AbortController();
    await this.#transcribe(
      this.#operation.signal,
      async () => ({
        mimeType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      }),
      append,
    );
  }

  async #transcribe(
    signal: AbortSignal,
    read: () => Promise<{ mimeType: string; bytes: Uint8Array }>,
    accept: (text: string, signal: AbortSignal) => void | Promise<void>,
  ) {
    this.#update('transcribing');
    try {
      const result = await read();
      if (signal.aborted) return;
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
      await accept(text.trim(), signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof Error && error.message === 'ai-provider-rate-limited') {
        throw new Error('转写服务已限流，未添加文字或发送消息。请稍后再试，或在 Nimi Home 检查服务额度。', {
          cause: error,
        });
      }
      throw error;
    } finally {
      if (!signal.aborted) {
        this.#operation = undefined;
        this.#update('idle');
      }
    }
  }

  async cancel() {
    this.#operation?.abort();
    this.#operation = undefined;
    this.#update('idle');
    await this.#port.cancel();
  }
}

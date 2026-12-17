import type { NimiLocalAppEmbodimentClient } from '@nimiplatform/sdk/app';

export type Receiver = NimiLocalAppEmbodimentClient;
export type Display = Awaited<ReturnType<Receiver['receive']>>;
type Part = 'body' | 'motion' | 'voice';

export async function material(client: Receiver, display: Display, part: Part, signal: AbortSignal) {
  let offset = 0;
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  const { displayId } = display;
  for (;;) {
    signal.throwIfAborted();
    const result = await client.receive({
      action: 'read',
      displayId,
      material: part,
      offset,
      ...(part === 'voice' ? { voiceId: display.voiceId } : {}),
    });
    signal.throwIfAborted();
    if (
      result.displayId !== displayId ||
      result.state !== display.state ||
      result.revision !== display.revision ||
      (part === 'voice' && result.voiceId !== display.voiceId)
    )
      throw new Error('展示关系或作品已更换');
    if (
      !result.data.byteLength ||
      result.total < offset + result.data.byteLength ||
      result.total > 64 * 1024 * 1024 ||
      (bytes && result.total !== bytes.length)
    )
      throw new Error('接收的作品数据不完整');
    bytes ??= new Uint8Array(result.total);
    bytes.set(result.data, offset);
    offset += result.data.length;
    if (offset === result.total) return bytes;
  }
}

export function eligible(display: Display) {
  return display.state === 'active' && display.canPlay && display.autoplay && !display.quiet;
}

export class SpeechOrder {
  #played = new Set<string>();
  #current = '';
  observe(display: Display, allow: boolean) {
    const current = display.voiceId || '';
    const changed = this.#current !== current;
    this.#current = current;
    const fresh = Boolean(current && !this.#played.has(current));
    if (fresh) this.#played.add(current);
    return { changed, play: fresh && allow && eligible(display) };
  }
}

import type { NimiLocalAppEmbodimentClient } from '@nimiplatform/sdk/app';
import type { LocalAppConversationScope } from '@nimiplatform/kit/features/chat/headless';
import type { Performer } from './work.ts';

export async function observeAppearance(
  client: Pick<NimiLocalAppEmbodimentClient, 'snapshot' | 'subscribe'>,
  scope: LocalAppConversationScope,
  actor: Performer,
  signal: AbortSignal,
) {
  const snapshot = await client.snapshot(scope);
  if (signal.aborted) return;
  let sequence = BigInt(snapshot.sequence);
  actor.setEmotion(snapshot.emotion?.name ?? '');
  let listeningTurn = '';
  actor.setPosture(snapshot.posture?.actionFamily ?? '');
  const events = await client.subscribe({ ...scope, afterSequence: snapshot.sequence });
  const stop = () => {
    void events.cancel().catch(() => {});
  };
  if (signal.aborted) {
    stop();
    return;
  }
  signal.addEventListener('abort', stop, { once: true });
  try {
    for await (const event of events) {
      if (signal.aborted) return;
      if (BigInt(event.sequence) <= sequence) continue;
      sequence = BigInt(event.sequence);
      if (event.kind === 'emotion') actor.setEmotion(event.payload.name);
      if (event.kind === 'posture') actor.setPosture(event.payload.actionFamily);
      if (event.kind === 'activity' && event.payload.name === 'listening') {
        listeningTurn = event.payload.turnRef;
        actor.play();
      }
      if (
        event.kind === 'voice-timing' &&
        event.payload.phase === 'interrupted' &&
        listeningTurn &&
        listeningTurn === event.payload.turnRef
      )
        actor.stop();
    }
    if (!signal.aborted) throw new Error('动作连接已中断');
  } finally {
    signal.removeEventListener('abort', stop);
    if (!signal.aborted) stop();
  }
}

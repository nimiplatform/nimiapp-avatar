import {
  localAppConversationMessageState,
  type CanonicalConversationProjection,
} from '@nimiplatform/kit/features/chat/headless';

type Turn = CanonicalConversationProjection['turns'][number];
type Message = CanonicalConversationProjection['messages'][number];

interface Caption {
  key: string;
  role: Message['role'] | 'outcome';
  text: string;
  label: string;
  reading?: boolean;
}

function isReply(item: Message) {
  return item.role === 'assistant' && (item.partial || item.parts.some((part) => part.kind === 'text'));
}

// A saved prefix, its turn's outcome, and the realtime session's closure
// are different facts. Only the conversation owner can finalize the text.
function partialLabel(turn: Turn | undefined, pending: boolean) {
  if (turn?.status === 'interrupted') return '回复已中断';
  if (turn?.status === 'failed') return '回复未完成';
  return pending ? '回复中' : '部分回复';
}

export function captionLines(
  projection: CanonicalConversationProjection | undefined,
  history: boolean,
  playback?: { messageId?: string; turnId?: string },
): Caption[] {
  if (!projection) return [];
  const { messages, state, transientByTurn } = projection;
  const spoken =
    !history &&
    playback &&
    messages.findLast(
      (item) =>
        item.role === 'assistant' &&
        (playback.messageId
          ? item.messageId === playback.messageId
          : !!playback.turnId && item.turnId === playback.turnId),
    );
  const turnId = state.textTurnId;
  const delta = !spoken && turnId ? transientByTurn[turnId]?.text : '';
  // An interruption notice needs its own message. Once a new turn
  // starts, the previous outcome stays with that turn in history.
  const latest = messages.at(-1)?.turnId;
  const visible = history ? messages : spoken ? [spoken] : messages.slice(-2).filter(m => m.turnId === latest);
  const lines: Caption[] = [];
  for (const item of visible) {
    const { partial, turn, textPending } = localAppConversationMessageState(projection, item);
    lines.push({
      key: item.messageId,
      ...(item === spoken && { reading: true }),
      role: item.role,
      text: item.parts.map((part) => (part.kind === 'text' ? part.text : '[图片]')).join(''),
      label: partial ? partialLabel(turn, textPending) : '',
    });
    // A turn may stop before any assistant text. Keep the admitted input
    // and show the outcome separately, without fabricating a reply.
    if (
      item.role === 'user' &&
      (turn?.status === 'interrupted' || turn?.status === 'failed') &&
      !(delta && turnId === turn.turnId) &&
      !messages.some((message) => message.turnId === turn.turnId && isReply(message))
    ) {
      lines.push({ key: 'notice:' + item.messageId, role: 'outcome', text: '', label: partialLabel(turn, false) });
    }
  }
  if (delta) {
    const turn = projection.turns.find((item) => item.turnId === turnId);
    lines.push({
      key: 'pending:' + turnId,
      role: 'assistant',
      text: delta,
      label: partialLabel(turn, turn?.status === 'active'),
    });
  }
  return history ? lines : lines.slice(-2);
}

// Resolve the last reply before checking completeness. Skipping a partial
// message in the search would silently read an older reply instead.
export function latestReadableId(projection: CanonicalConversationProjection | undefined) {
  if (!projection || projection.state.textTurnId) return;
  const latest = projection.messages.findLast(isReply);
  if (latest?.partial === false && latest.turnId === projection.messages.at(-1)?.turnId)
    return latest.messageId;
}

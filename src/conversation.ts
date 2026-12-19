import {
  AgentSubmissionSaveError,
  agentSubmissionRejection,
  createAgentComposerPersistence,
  observeLocalAppConversation,
  reconcileAgentSubmission,
  type AgentPendingSubmission,
  type CanonicalConversationProjection,
  type LocalAppConversationScope,
} from '@nimiplatform/kit/features/chat/headless';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export class UnconfirmedSubmission extends Error {}

export interface Chat {
  projection?: CanonicalConversationProjection;
  text: string;
  pending: AgentPendingSubmission | null;
  status: 'loading' | 'ready' | 'error';
  saving: boolean;
  unsaved: boolean;
  sending: boolean;
  refusal?: string;
}
export function newChat(): Chat {
  return { text: '', status: 'loading', saving: false, sending: false, unsaved: false, pending: null };
}

interface DraftScope {
  isCurrent: () => boolean;
  writes: Map<string, Promise<void>>;
  unsaved: Map<string, string>;
}

export class Conversation {
  #owner: DraftScope;
  #binding?: string;
  #opening?: Promise<void>;
  #preparing?: Promise<void>;
  #observed: Chat['status'] = 'loading';
  #draftReady = false;
  #keepRefusal = false;
  #draft = { current: '', revision: 0 };
  #change = () => {};
  #persistence?: ReturnType<typeof createAgentComposerPersistence>;
  #observation?: ReturnType<typeof observeLocalAppConversation>;
  #client: NimiAppRuntimeClient;
  #scope: LocalAppConversationScope;
  #visible: () => boolean;
  #notify: (chat: Chat) => void;
  #closed = false;
  #state = newChat();

  constructor(
    client: NimiAppRuntimeClient,
    scope: LocalAppConversationScope,
    visible: () => boolean,
    notify: (chat: Chat) => void,
    owner: DraftScope,
  ) {
    this.#owner = owner;
    this.#client = client;
    this.#scope = scope;
    this.#visible = visible;
    this.#notify = notify;
  }

  #patch(value: Partial<Omit<Chat, 'status'>>) {
    if (this.#closed) return;
    // Messages can arrive before the private draft and its pending receipt.
    const status = this.#observed === 'ready' && !this.#draftReady ? 'loading' : this.#observed;
    this.#state = { ...this.#state, ...value, status };
    this.#notify(this.#state);
  }

  async open() {
    if (this.#closed || !this.#owner.isCurrent()) return;
    if (this.#opening) return this.#opening;
    if (this.#persistence) return;
    this.#opening = this.#initialize()
      .catch((error) => {
        if (this.#closed || !this.#owner.isCurrent()) return;
        this.#observation?.close();
        this.#observation = undefined;
        this.#observed = 'error';
        this.#patch({ projection: undefined });
        throw error;
      })
      .finally(() => {
        this.#opening = undefined;
      });
    return this.#opening;
  }

  async #initialize() {
    this.#observed = 'loading';
    this.#patch({});
    const client = this.#client;
    const { agentHandle } = this.#scope;
    const opened = await client.conversation.open({ agentHandle });
    if (this.#closed) return;
    if (opened.conversationAnchorId !== this.#scope.conversationAnchorId)
      throw new Error('会话已更换，请从 Home 重新打开伙伴');
    // Resolve the private key before starting a subscription on this attempt.
    const selected = (await client.agents.listReferences()).find(
      (item) => item.agentHandle === agentHandle,
    );
    if (this.#closed) return;
    if (!selected) throw new Error('无法打开这位伙伴在本应用的草稿');
    this.#binding = selected.agentBinding;
    this.#observation = observeLocalAppConversation({
      conversation: client.conversation,
      scope: this.#scope,
      onProjection: (projection) => this.#patch({ projection }),
      onStatus: (status) => {
        this.#observed = status;
        this.#patch(status === 'error' ? { projection: undefined } : {});
      },
    });
    // The public conversation and display can already be live. Only the same
    // authorized binding must wait for its preceding private write.
    const prior = this.#owner.writes.get(this.#binding);
    if (prior) await prior;
    if (this.#closed || !this.#owner.isCurrent()) return;
    this.#persistence = createAgentComposerPersistence({
      agentBinding: selected.agentBinding,
      draft: this.#draft,
      storage: client.storage,
      isCurrent: this.#owner.isCurrent,
      subscribe: (notify) => {
        this.#change = notify;
        return () => {
          this.#change = () => {};
        };
      },
      onRestored: () =>
        this.#patch({ text: this.#owner.unsaved.get(selected.agentBinding) ?? this.#draft.current }),
      onState: (status) => {
        if (status === 'saved' && !this.#draftReady) {
          this.#draftReady = true;
          // Only restore local changes after Kit has read the pending receipt.
          // Leave a failed write visible for retry, including an intentional clear.
          const text = this.#owner.unsaved.get(selected.agentBinding);
          this.#owner.unsaved.delete(selected.agentBinding);
          if (text !== undefined && text !== this.#draft.current) {
            this.#draft.current = text;
            this.#draft.revision++;
            this.#patch({ text, saving: false, unsaved: true });
            return;
          }
        }
        this.#patch({ saving: status === 'saving', unsaved: status === 'unsaved' });
      },
      onSubmission: (pending) => this.#patch({ pending }),
    });
    await this.#persistence.ready;
  }

  #setDraft(text: string) {
    this.#draft.current = text;
    this.#draft.revision++;
    this.#patch({ text, refusal: this.#keepRefusal ? this.#state.refusal : undefined });
  }

  edit(text: string) {
    if (this.#closed || !this.#draftReady) return;
    this.#setDraft(text);
    this.#change();
  }

  #retainTranscript(text: string) {
    const previous = this.#draft.current;
    this.#setDraft(previous ? previous + ' ' + text : text);
    return previous ? '转写已追加到草稿末尾，请核对全部文字。' : '转写已放回草稿。';
  }

  async refresh() {
    if (!this.#persistence) return this.open();
    await this.#persistence.retry();
    await this.#observation?.refresh();
  }

  async send(text = this.#state.text, signal?: AbortSignal) {
    const value = text.trim();
    if (!value || !this.#visible() || this.#closed || signal?.aborted || this.#state.sending) return;
    const store = this.#persistence;
    if (!store || this.#state.status !== 'ready') throw new Error('对话尚未准备好，请稍后再试');
    if (this.#state.pending) throw new Error('请先核对上一条消息');
    // The field is free for the next sentence. Kit still owns the original
    // draft until the request is accepted or needs receipt reconciliation.
    const revision = this.#draft.revision;
    this.#keepRefusal = false;
    this.#patch({ sending: true, text: signal ? this.#state.text : '', refusal: undefined });
    let refusal: string | undefined;
    const pending = {
      requestId: crypto.randomUUID(),
      conversationAnchorId: this.#scope.conversationAnchorId,
      text: value,
      artifactIds: [],
    };
    try {
      this.#preparing = store.prepare(
        pending,
        signal ? { preserveDraft: true, signal } : { textRevision: revision },
      );
      try {
        await this.#preparing;
      } catch (error) {
        if (!(error instanceof AgentSubmissionSaveError)) throw error;
        if (this.#closed || signal?.aborted || !this.#owner.isCurrent()) return;
        const kept = signal ? this.#retainTranscript(value) : '';
        refusal = '未发送。' + kept + '请先重试保存草稿。';
        return;
      }
      this.#preparing = undefined;
      if (signal?.aborted || !this.#visible() || this.#closed) {
        if (!signal) refusal = '窗口已收起，上一句未发送。';
        await store.acknowledge(pending.requestId);
        return;
      }
      const clearSubmittedText = () => {
        // Closing retires the view before Kit finishes its last local write.
        // Acknowledge only after consuming the exact submitted revision.
        if (!signal && revision === this.#draft.revision && this.#owner.isCurrent()) this.#setDraft('');
      };
      try {
        await this.#client.conversation.send({
          ...this.#scope,
          requestId: pending.requestId,
          parts: [{ kind: 'text', text: value }],
        });
      } catch (error) {
        const reason = agentSubmissionRejection(error);
        if (reason) {
          if (!this.#owner.isCurrent()) return;
          // Clear the submission and retain any transcript in a single Kit
          // write. A newer typed draft always wins over the original input.
          const kept = signal ? this.#retainTranscript(value) : '';
          const guidance =
            reason === 'AGENT_BUSY'
              ? '伙伴正忙，请稍后再发送。'
              : '请先在 Nimi Home 配置伙伴的对话模型，再发送。';
          refusal = '未发送。' + kept + guidance;
          await store.acknowledge(pending.requestId);
          return;
        }
        clearSubmittedText();
        throw new UnconfirmedSubmission('尚未确认发送结果。请核对回执，避免重复发送。');
      }
      clearSubmittedText();
      await store.acknowledge(pending.requestId);
    } finally {
      this.#preparing = undefined;
      // A refusal must not replace the new draft, or vanish on its next key.
      this.#keepRefusal = !!refusal && !signal && revision !== this.#draft.revision;
      if (this.#keepRefusal) refusal += '\n' + text;
      this.#patch({ sending: false, text: this.#draft.current, refusal });
    }
  }

  async reconcile(sendIfMissing: boolean) {
    const { pending } = this.#state;
    if (this.#closed || !this.#visible() || !pending || this.#state.sending) return;
    if (pending.conversationAnchorId !== this.#scope.conversationAnchorId)
      throw new Error('原提交属于另一会话，不能在此处继续');
    this.#patch({ sending: true });
    try {
      const confirmed = await reconcileAgentSubmission({
        conversation: this.#client.conversation,
        agentHandle: this.#scope.agentHandle,
        submission: pending,
        sendIfMissing,
        isCurrent: () => !this.#closed && this.#visible(),
      }).catch(() => {
        throw new UnconfirmedSubmission('仍无法确认原请求是否已接收。请稍后再查回执。');
      });
      if (!confirmed) throw new UnconfirmedSubmission('最近的记录里没有找到该消息，仍无法确认是否已接收。');
      await this.#persistence?.acknowledge(pending.requestId);
      await this.#observation?.refresh();
    } finally {
      this.#patch({ sending: false });
    }
  }

  async interrupt(turn: string) {
    if (!turn || turn !== this.#state.projection?.state.textTurnId || this.#closed || !this.#visible()) {
      throw new Error('原回复已结束');
    }
    await this.#client.conversation.interruptTurn({ ...this.#scope, expectedTurnId: turn });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#observation?.close();
    const store = this.#persistence;
    const binding = this.#binding;
    if (!store || !binding) return;
    const retain = () => {
      if (this.#draftReady && this.#owner.isCurrent()) this.#owner.unsaved.set(binding, this.#draft.current);
    };
    if (this.#state.unsaved) retain();
    if (
      !this.#owner.isCurrent() ||
      this.#state.unsaved ||
      (!this.#state.saving && !this.#state.sending && !this.#draft.revision)
    ) {
      store.close();
      return;
    }
    // Stop UI work immediately. Keep Kit's coalesced write alive only in
    // the original App scope. An unknown network receipt is never awaited.
    const save = async () => {
      try {
        await this.#preparing?.catch(() => {});
        await store.ready;
        if (this.#owner.isCurrent() && !(await store.flush())) retain();
      } finally {
        store.close();
        this.#owner.writes.delete(binding);
      }
    };
    this.#owner.writes.set(binding, save());
  }
}

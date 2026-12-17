import type { NimiAppScope } from '@nimiplatform/app-shell';
import { createBrowserAppConversationHostPort } from '@nimiplatform/kit/features/chat/headless';
import { observeAppearance } from './appearance.ts';
import { VoiceOutput } from './audio.ts';
import { VoiceInput, type Recording } from './capture.ts';
import { latestReadableId } from './captions.ts';
import { Call, type CallLimit, type CallState } from './call.ts';
import { Conversation, newChat, type Chat } from './conversation.ts';
import { material, eligible, SpeechOrder, type Display, type Receiver } from './display.ts';
import { Stage } from './stage.ts';
import type { Work } from './work.ts';

export interface View {
  display?: Display;
  preview?: string;
  notes: string[];
  error: string;
  busy: boolean;
  visible: boolean;
  muted: boolean;
  chat: Chat;
  playing: boolean;
  reading?: string;
  recording: Recording;
  call?: CallState;
  remainingSeconds?: number;
  hasMotion: boolean;
}

export const emptyView: View = {
  notes: [],
  error: '',
  busy: false,
  visible: true,
  muted: false,
  chat: newChat(),
  playing: false,
  recording: 'idle',
  hasMotion: false,
};

export class Companion {
  stage?: Stage;
  chat?: Conversation;
  input?: VoiceInput;
  call?: Call;
  #scope?: NimiAppScope;
  #receiver?: Receiver;
  #view = emptyView;
  #target: HTMLElement;
  #notify: (change: View) => void;
  #load?: AbortController;
  #lease?: AbortController;
  #appearance?: AbortController;
  #order = new SpeechOrder();
  #audio = new VoiceOutput((playing) => this.#set(playing ? { playing } : { playing, reading: undefined }));
  get progress() {
    return this.#audio.progress;
  }
  #poller?: ReturnType<typeof setTimeout>;
  #release?: Promise<void>;
  #draftWrites = new Map<string, Promise<void>>();
  #lastVisibility = Promise.resolve();
  #stopped = false;
  #connectionIssue = '';

  constructor(target: HTMLElement, notify: (change: View) => void) {
    this.#target = target;
    this.#notify = notify;
  }
  #set(change: Partial<View>) {
    if (this.#stopped) return;
    this.#view = { ...this.#view, ...change };
    this.#notify(this.#view);
  }
  report = (reason: unknown) => {
    this.#set({ error: reason instanceof Error ? reason.message : String(reason) });
  };
  dismiss = () => this.#set({ error: '' });

  connect(scope: NimiAppScope | null) {
    if (this.#stopped || this.#scope === (scope ?? undefined)) return;
    const previous = this.#scope;
    this.#scope = scope ?? undefined;
    this.#draftWrites = new Map();
    clearTimeout(this.#poller);
    this.#receiver = undefined;
    this.#connectionIssue = '';
    this.#load?.abort();
    this.#set({ busy: false });
    if (previous) void this.#retire().catch(this.report);
    if (!scope || scope.signal.aborted) return;
    scope.signal.addEventListener(
      'abort',
      () => {
        if (this.#scope === scope) this.connect(null);
      },
      { once: true },
    );
    this.#receiver = scope.client.embodiment;
    void this.#poll(scope, this.#receiver);
  }

  async #poll(scope: NimiAppScope, client: Receiver) {
    try {
      if (this.#release) await this.#release;
      if (scope !== this.#scope || this.#stopped) return;
      const current = this.#view.display;
      const next = await client.receive({
        action: 'poll',
        ...(current ? { displayId: current.displayId } : {}),
      });
      if (scope !== this.#scope || current !== this.#view.display || this.#stopped) return;
      if (this.#connectionIssue === this.#view.error && this.#connectionIssue) this.dismiss();
      this.#connectionIssue = '';
      if (next.state === 'prepare' || (next.state === 'active' && !current))
        await this.#admit(next, scope, client);
      else if (
        next.state === 'active' &&
        current &&
        next.displayId === current.displayId &&
        next.revision === current.revision
      ) {
        this.#speech(next, client);
      } else if (current || next.state === 'released') {
        const displayId = current?.displayId || next.displayId;
        await this.#retire();
        if (displayId) await client.receive({ action: 'release', displayId });
      }
    } catch (error) {
      if (scope !== this.#scope || this.#stopped) return;
      if (this.#view.display) await this.#retire().catch(this.report);
      const reason = error instanceof Error ? error.message : String(error);
      const message =
        reason === 'local-app-operation-unsupported'
          ? '当前 Nimi 版本尚不支持桌面接收。请更新 Nimi 并重新打开，或先在本机预览。'
          : reason;
      if (this.#connectionIssue !== message) this.report(message);
      this.#connectionIssue = message;
    } finally {
      if (scope === this.#scope && !this.#stopped)
        this.#poller = setTimeout(() => void this.#poll(scope, client), 450);
    }
  }

  async #admit(request: Display, scope: NimiAppScope, client: Receiver) {
    const { displayId } = request;
    const old = this.#view.display;
    this.#load?.abort();
    const preparation = new AbortController();
    this.#load = preparation;
    const { signal } = preparation;
    let candidate: Stage | undefined;
    let active = request.state === 'active';
    this.#set({ busy: true, error: '' });
    try {
      if (request.format !== 'self' && request.format !== 'vrm' && request.format !== 'glb') {
        throw new Error('请选择本应用支持的形象');
      }
      if (request.format !== 'vrm' && request.hasMotion) {
        throw new Error('二维和自绘作品不能附加 VRMA');
      }
      const work: Work | 'self' =
        request.format === 'self'
          ? 'self'
          : {
              format: request.format,
              body: (await material(client, request, 'body', signal)).buffer,
              motion: request.hasMotion
                ? (await material(client, request, 'motion', signal)).buffer
                : undefined,
            };
      signal.throwIfAborted();
      candidate = await Stage.prepare(work);
      signal.throwIfAborted();
      const next = active ? request : await client.receive({ action: 'activate', displayId });
      active = next.state === 'active' && next.displayId === displayId;
      signal.throwIfAborted();
      if (
        !active ||
        !next.agentHandle ||
        !next.conversationAnchorId ||
        next.revision !== request.revision ||
        next.format !== request.format ||
        next.hasMotion !== request.hasMotion ||
        next.agentHandle !== request.agentHandle ||
        next.conversationAnchorId !== request.conversationAnchorId
      ) {
        throw new Error('指定的伙伴或作品已不可用，请从 Home 重新选择');
      }
      await this.#retire();
      if (old && old.displayId !== displayId)
        await client.receive({ action: 'release', displayId: old.displayId }).catch(() => {
          if (!signal.aborted) this.report('旧窗口的停声回执未确认。系统确认可播放前，本窗口会保持安静');
        });
      signal.throwIfAborted();
      const lease = new AbortController();
      this.#lease = lease;
      this.#order = new SpeechOrder();
      this.#order.observe(next, false);
      this.#show(candidate, next);
      candidate = undefined;
      const bound = { agentHandle: next.agentHandle, conversationAnchorId: next.conversationAnchorId };
      this.chat = new Conversation(
        scope.client,
        bound,
        () => !lease.signal.aborted && this.#view.visible,
        (chat) => {
          if (!lease.signal.aborted) this.#set({ chat });
        },
        { writes: this.#draftWrites, isCurrent: () => this.#scope === scope && !scope.signal.aborted },
      );
      this.input = new VoiceInput(
        createBrowserAppConversationHostPort().voiceInput,
        scope.client.conversation,
        bound,
        (recording) => {
          if (!lease.signal.aborted) this.#set({ recording });
        },
      );
      void this.chat.open().catch((error) => {
        if (!lease.signal.aborted) this.report(error);
      });
      window.avatarWindow.control('recall');
      if (this.#view.visible) {
        this.#watchAppearance();
        await this.#visibility();
      }
    } catch (error) {
      candidate?.dispose();
      if (signal.aborted) {
        if (!scope.signal.aborted)
          await client.receive({ action: active ? 'release' : 'reject', displayId }).catch(this.report);
        return;
      }
      if (active) await this.#retire().catch(this.report);
      await client.receive({ action: active ? 'release' : 'reject', displayId }).catch(() => {});
      this.report(error);
    } finally {
      if (this.#load === preparation) this.#set({ busy: false });
    }
  }

  #watchAppearance() {
    const display = this.#view.display;
    const actor = this.stage?.actor;
    if (!this.#receiver || !display || !actor) return;
    this.#appearance?.abort();
    this.#appearance = new AbortController();
    const { signal } = this.#appearance;
    const { agentHandle, conversationAnchorId } = display;
    void observeAppearance(this.#receiver, { agentHandle, conversationAnchorId }, actor, signal).catch(
      (error) => {
        if (!signal.aborted) this.report(error);
      },
    );
  }

  #show(stage: Stage, display?: Display, preview?: string) {
    this.stage?.dispose();
    this.stage = stage;
    stage.mount(this.#target, this.#audio.mouth);
    if (!this.#view.visible) stage.pause();
    this.#set({
      display,
      preview,
      notes: stage.actor.notices,
      hasMotion: Boolean(stage.actor.clip || stage.actor.onListen),
    });
  }

  async preview(files: File[] | 'self') {
    if (this.#view.display || this.#view.busy) return;
    const load = new AbortController();
    this.#load = load;
    this.#set({ busy: true, error: '' });
    try {
      if (files === 'self') {
        const cat = await Stage.prepare('self');
        if (load.signal.aborted) cat.dispose();
        else this.#show(cat, undefined, '奶糖');
        return;
      }
      const bodies = files.filter((file) => /\.(vrm|glb)$/i.test(file.name));
      const motions = files.filter((file) => /\.vrma$/i.test(file.name));
      if (
        bodies.length !== 1 ||
        motions.length > 1 ||
        files.length !== bodies.length + motions.length ||
        files.some((file) => file.size > 64 * 1024 * 1024)
      )
        throw new Error('请选择一个身体，可同时选择一个 VRMA。每个文件最多 64 MiB');
      const body = bodies[0];
      const stage = await Stage.prepare({
        body: await body.arrayBuffer(),
        motion: await motions[0]?.arrayBuffer(),
        format: /\.glb$/i.test(body.name) ? 'glb' : 'vrm',
      });
      if (load.signal.aborted) stage.dispose();
      else this.#show(stage, undefined, body.name);
    } catch (reason) {
      if (!load.signal.aborted) this.report(reason);
    } finally {
      if (this.#load === load) this.#set({ busy: false });
    }
  }

  #speech(display: Display, client: Receiver) {
    const signal = this.#lease?.signal;
    if (!signal) return;
    const { visible, muted, display: previous } = this.#view;
    const { changed, play } = this.#order.observe(display, visible && !muted && !this.call);
    this.#set({ display });
    if (display.quiet && !previous?.quiet && !this.call && !this.#audio.manual) this.#audio.stop();
    if (this.call || this.#audio.manual) return;
    if (changed || !eligible(display)) this.#audio.stop();
    if (!play) return;
    const { displayId, voiceId, voiceTurnRef } = display;
    void this.#audio
      .play(
        false,
        () => material(client, display, 'voice', signal),
        async () => {
          const actual = await client.receive({ action: 'poll', displayId });
          return (
            !signal.aborted &&
            this.#view.visible &&
            !this.#view.muted &&
            !this.call &&
            actual.displayId === displayId &&
            actual.voiceId === voiceId &&
            actual.voiceTurnRef === voiceTurnRef &&
            eligible(actual)
          );
        },
      )
      .catch(this.report);
  }

  async read(messageId: string) {
    const display = this.#view.display;
    const scope = this.#scope;
    const lease = this.#lease;
    if (!display || !scope || !lease || this.#view.muted || !this.#view.visible || this.call) return;
    if (latestReadableId(this.#view.chat.projection) !== messageId) return;
    const { agentHandle, conversationAnchorId } = display;
    const { conversation } = scope.client;
    const bound = { agentHandle, conversationAnchorId };
    await this.#audio.play(
      true,
      async () => {
        this.#set({ reading: messageId });
        const rendered = await conversation.renderVoice({
          ...bound,
          messageId,
          requestId: crypto.randomUUID(),
        });
        lease.signal.throwIfAborted();
        if (rendered.status !== 'ready') throw new Error(rendered.message || rendered.reasonCode);
        return (await conversation.readArtifact({ ...bound, artifactId: rendered.artifactId })).bytes;
      },
      async () => !lease.signal.aborted && this.#view.visible && !this.call && !this.#view.muted,
    );
  }
  stopVoice = () => this.#audio.stop();

  async quiet(value: boolean) {
    const display = this.#view.display;
    if (!display || !this.#receiver) return;
    if (value && !this.call && !this.#audio.manual) this.#audio.stop();
    await this.#receiver.request({ action: 'quiet', agentHandle: display.agentHandle, quiet: value });
  }

  async mute(value: boolean) {
    this.#set({ muted: value });
    if (value) {
      this.#audio.stop();
      if (this.call) {
        await this.closeCall();
        return;
      }
    }
    await this.#visibility();
  }

  async #visibility() {
    const { display, visible, muted } = this.#view;
    if (!display || !this.#receiver) return;
    const action = !visible ? 'hidden' : muted || this.call ? 'muted' : 'visible';
    const receiver = this.#receiver;
    // Serialize visibility edges. A delayed hide must precede the following recall,
    // and an already retired grant must never be reactivated.
    const lease = this.#lease;
    const send = this.#lastVisibility.then(async () => {
      if (!lease?.signal.aborted) await receiver.receive({ action, displayId: display.displayId });
    });
    this.#lastVisibility = send.catch(() => {});
    await send;
  }

  visible = (visible: boolean) => {
    if (visible === this.#view.visible || this.#stopped) return;
    this.#set({ visible });
    if (!visible) {
      this.stage?.pause();
      this.#appearance?.abort();
      this.#audio.stop();
      void this.input?.cancel().catch(this.report);
      if (this.call) void this.closeCall().catch(this.report);
    } else {
      this.stage?.resume();
      this.#watchAppearance();
    }
    void this.#visibility().catch(this.report);
  };

  async transcribe(file: File, displayId: string) {
    const { display, visible, chat } = this.#view;
    const composer = this.chat;
    if (
      !display ||
      display.displayId !== displayId ||
      !visible ||
      !composer ||
      this.call ||
      chat.pending ||
      chat.sending
    )
      return;
    await this.input?.file(file, (text) => {
      if (this.chat !== composer || !this.#view.visible) return;
      const existing = this.#view.chat.text;
      composer.edit(existing ? existing + ' ' + text : text);
    });
  }

  async beginCall(limitSeconds: CallLimit = 0) {
    const { display, visible, muted } = this.#view;
    if (!display || !this.#scope || !visible || muted || this.call) return;
    const deadline = limitSeconds ? performance.now() + limitSeconds * 1000 : undefined;
    this.dismiss();
    this.#audio.stop();
    const { agentHandle, conversationAnchorId } = display;
    const lease = this.#lease;
    const call: Call = new Call(
      this.#scope.client,
      { agentHandle, conversationAnchorId },
      this.#audio,
      (state) => {
        if (lease?.signal.aborted || this.call !== call) return;
        if (state.lifecycle === 'closing') this.#audio.stop();
        const terminal = state.lifecycle === 'closed' || state.lifecycle === 'failed';
        this.#set({ call: state, ...(terminal ? { remainingSeconds: undefined } : {}) });
      },
    );
    this.call = call;
    this.#set({ call: call.state, remainingSeconds: undefined });
    if (deadline !== undefined) {
      call.countDown(deadline, (remainingSeconds) => {
        if (this.call !== call || lease?.signal.aborted) return;
        this.#set({ remainingSeconds });
        if (remainingSeconds === 0)
          void this.closeCall().catch((error) => {
            if (this.call === call && !lease?.signal.aborted && !call.state.closeUnconfirmed)
              this.report(error);
          });
      });
    }
    try {
      await this.#visibility();
      if (this.call === call && this.#view.visible) await call.start();
    } catch (error) {
      // A manual stop or timeout already owns late Open and its Close.
      if (this.call !== call || call.retired || lease?.signal.aborted) return;
      await this.closeCall();
      if (!lease?.signal.aborted) throw error;
    }
  }

  async closeCall() {
    const call = this.call;
    if (!call) return;
    await call.close();
    if (this.call === call) {
      this.call = undefined;
      this.#set({ call: undefined, remainingSeconds: undefined });
      await this.#visibility();
    }
  }

  async #retire() {
    this.#lease?.abort();
    this.#lastVisibility = Promise.resolve();
    this.#appearance?.abort();
    this.#audio.stop();
    this.chat?.close();
    this.chat = undefined;
    this.stage?.dispose();
    this.stage = undefined;
    // Replace the session view so optional fields from the previous grant
    // cannot survive release or be reused by the next poll.
    const { visible, muted, busy } = this.#view;
    this.#view = { ...emptyView, visible, muted, busy };
    if (!this.#stopped) this.#notify(this.#view);
    const capture = this.input;
    this.input = undefined;
    this.#release = Promise.all([capture?.cancel(), this.closeCall()]).then(() => {});
    try {
      await this.#release;
    } finally {
      this.#release = undefined;
    }
  }

  async refresh() {
    this.#watchAppearance();
    await this.chat?.refresh();
  }
  async stop() {
    this.#set({ busy: false });
    const current = this.#view.display;
    this.#load?.abort();
    await this.#retire();
    if (current) await this.#receiver?.receive({ action: 'release', displayId: current.displayId });
  }

  async dispose() {
    this.#stopped = true;
    clearTimeout(this.#poller);
    try {
      await this.stop();
    } finally {
      this.#audio.dispose();
      await this.#finishDrafts();
    }
  }

  async #finishDrafts() {
    // A normal switch never waits on private storage. On explicit App exit
    // allow local writes a short grace period after all media is released.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (this.#draftWrites.size)
        await Promise.race([
          Promise.allSettled(this.#draftWrites.values()),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 2000);
          }),
        ]);
    } finally {
      clearTimeout(timer);
      this.#scope = undefined;
    }
  }
}

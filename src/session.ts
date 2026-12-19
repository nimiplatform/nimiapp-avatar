import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import {
  createBrowserAppConversationHostPort,
  isLocalAppConversationAccessDenied,
} from '@nimiplatform/kit/features/chat/headless';
import { observeAppearance } from './appearance.ts';
import { VoiceOutput } from './audio.ts';
import { VoiceInput, RecordingError, type Recording } from './capture.ts';
import { latestReadableId } from './captions.ts';
import { Call, type CallLimit, type CallState } from './call.ts';
import { Conversation, newChat, type Chat } from './conversation.ts';
import { material, eligible, SpeechOrder, type Display, type Receiver } from './display.ts';
import { Stage } from './stage.ts';
import type { Work } from './work.ts';

export interface View {
  display?: Display;
  preview?: { name: string; motion?: string; vrm?: File };
  notes: string[];
  mouthNotice?: string;
  canSmile: boolean;
  motionPlaying: boolean;
  error: string;
  opening?: 'preview' | 'handoff' | 'recovering';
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
  canSmile: false,
  motionPlaying: false,
  error: '',
  visible: true,
  muted: false,
  chat: newChat(),
  playing: false,
  recording: 'idle',
  hasMotion: false,
};

function sameGrant(next: Display | undefined, request: Display): next is Display {
  return (
    next?.state === 'active' &&
    next.displayId === request.displayId &&
    !!next.agentHandle &&
    next.agentHandle === request.agentHandle &&
    !!next.conversationAnchorId &&
    next.conversationAnchorId === request.conversationAnchorId &&
    next.format === request.format &&
    next.hasMotion === request.hasMotion &&
    next.revision === request.revision
  );
}

const maxRetries = 3;
function temporary(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  // Only an explicit SDK or bridge flag authorizes another attempt.
  const details = 'details' in error ? error.details : undefined;
  const retryable =
    'retryable' in error
      ? error.retryable
      : details && typeof details === 'object' && 'retryable' in details
        ? details.retryable
        : false;
  return retryable === true && !accessDenied(error);
}
function accessDenied(error: unknown) {
  const { reasonCode, code } = extractNimiErrorFields(error);
  const reason = (reasonCode || code || '').toUpperCase().replaceAll('-', '_');
  return isLocalAppConversationAccessDenied({ reasonCode: reason });
}
const mediaWarning = '旧窗口的录音或通话未确认关闭，可能仍在计费。请在 Nimi Home 停止此应用。';
const stopWarning = '旧窗口的停声回执未确认。系统确认可播放前，本窗口会保持安静';
const pauseWarning = '尚未确认暂停自动播报。本窗口会保持安静。';
interface PauseReport {
  action: 'muted' | 'hidden';
  retries: number;
}
interface StopReceipt {
  scope: NimiAppScope;
  displayId: string;
  finishMedia?: () => Promise<void>;
  retries: number;
}

export class Companion {
  stage?: Stage;
  onReleased?: (lastView: View) => void;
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
  get scope() {
    return this.#scope;
  }
  get progress() {
    return this.#audio.progress;
  }
  #poller?: ReturnType<typeof setTimeout>;
  #release?: Promise<boolean>;
  #retryStops?: StopReceipt[];
  #stopIssue?: string;
  #lastActivation?: string;
  #recheck?: { grant: Display; retries: number };
  #draftWrites = new Map<string, Promise<void>>();
  #unsavedDrafts = new Map<string, string>();
  #quietWrites = new Map<string, Promise<void>>();
  #pause?: PauseReport;
  #lastVisibility?: Promise<void>;
  #visibilityEpoch = 0;
  #hideRevision = 0;
  #awaitingRecall = false;
  #stopped = false;
  #connectionIssue = '';
  #recordingError = false;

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
    this.#recordingError = reason instanceof RecordingError;
    this.#set({ error: reason instanceof Error ? reason.message : String(reason) });
  };
  dismiss = () => {
    this.#recordingError = false;
    this.#set({ error: '' });
  };

  connect(scope: NimiAppScope | null) {
    if (this.#stopped || this.#scope === (scope ?? undefined)) return;
    const previous = this.#scope;
    this.#scope = scope ?? undefined;
    this.#lastActivation = undefined;
    this.#stopIssue = undefined;
    this.#retryStops = undefined;
    this.#recheck = undefined;
    this.#draftWrites = new Map();
    this.#unsavedDrafts.clear();
    this.#quietWrites = new Map();
    clearTimeout(this.#poller);
    this.#receiver = undefined;
    this.#connectionIssue = '';
    this.#load?.abort();
    this.#set({ opening: undefined });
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

  #owns(scope: NimiAppScope) {
    return this.#scope === scope && !scope.signal.aborted && this.#receiver === scope.client.embodiment;
  }

  // A stop belongs only to the original App scope and display. Retry a
  // transient refusal on ordinary poll ticks, never by stopping the new UI.
  async #confirmStop(receipt: StopReceipt, recheck = false) {
    const { scope, displayId } = receipt;
    if (!this.#owns(scope)) return false;
    const exiting = this.#stopped;
    try {
      if (receipt.finishMedia) {
        await receipt.finishMedia();
        receipt.finishMedia = undefined;
      }
      if (!this.#owns(scope)) return false;
      if (recheck) return true;
      const reply = await scope.client.embodiment.receive({ action: 'release', displayId });
      if (reply.state !== 'released' || reply.displayId !== displayId) throw new Error(stopWarning);
      if (this.#owns(scope) && this.#stopIssue === displayId) {
        this.#stopIssue = undefined;
        if (this.#view.error === stopWarning || this.#view.error === mediaWarning) this.dismiss();
      }
      return true;
    } catch (error) {
      if (!this.#owns(scope)) return false;
      if (!this.#stopped && receipt.retries < maxRetries && temporary(error)) {
        receipt.retries++;
        (this.#retryStops ??= []).push(receipt);
      }
      this.#stopIssue = displayId;
      this.report(receipt.finishMedia ? mediaWarning : stopWarning);
      if (exiting) throw error;
      return false;
    }
  }

  // A voice recheck can see the same level-triggered recall as the regular
  // poll. Neither may reopen a window after a newer visibility decision.
  async #readDisplay(client: Receiver, displayId?: string) {
    const lease = this.#lease;
    const epoch = this.#visibilityEpoch;
    const outstanding = this.#awaitingRecall;
    const reporting = !!this.#lastVisibility;
    const result = await client.receive({ action: 'poll', ...(displayId ? { displayId } : {}) });
    const current = this.#view.display;
    if (
      current &&
      displayId === current.displayId &&
      sameGrant(result, current) &&
      lease &&
      !lease.signal.aborted &&
      lease === this.#lease &&
      client === this.#receiver &&
      !this.#stopped &&
      !this.#view.opening &&
      !reporting &&
      !this.#pause &&
      epoch === this.#visibilityEpoch
    ) {
      if (result.recall && !this.#awaitingRecall) {
        this.#awaitingRecall = true;
        window.avatarWindow.control('recall', this.#hideRevision);
      } else if (!result.recall && outstanding) {
        // Runtime expired or cancelled the request before the window replied.
        this.#awaitingRecall = false;
      }
    }
    return result;
  }

  async #poll(scope: NimiAppScope, client: Receiver) {
    try {
      if (this.#release) await this.#release;
      if (!this.#owns(scope) || this.#stopped) return;
      const retries = this.#retryStops;
      this.#retryStops = undefined;
      for (const receipt of retries ?? []) void this.#confirmStop(receipt);
      const current = this.#view.display;
      const recovering = this.#recheck;
      const target = current?.displayId ?? recovering?.grant.displayId;
      const epoch = this.#visibilityEpoch;
      const hideRevision = this.#hideRevision;
      const next = await this.#readDisplay(client, target);
      if (
        !this.#owns(scope) ||
        current !== this.#view.display ||
        recovering !== this.#recheck ||
        this.#stopped
      )
        return;
      if (this.#connectionIssue === this.#view.error && this.#connectionIssue) this.dismiss();
      this.#connectionIssue = '';
      if (
        next.state === 'prepare' ||
        (next.state === 'active' && !current && (!recovering || sameGrant(next, recovering.grant)))
      )
        await this.#admit(next, scope, client, epoch, hideRevision);
      else if (current && sameGrant(next, current)) {
        if (epoch === this.#visibilityEpoch) this.#speech(next, client);
        if (this.#pause && !this.#lastVisibility) {
          if (this.#pause.retries >= maxRetries) {
            if ((await this.#retire(scope, current.displayId)) && this.#owns(scope))
              this.report('无法确认暂停自动播报，已停止显示。');
          } else {
            this.#pause.retries++;
            void this.#visibility(this.#pause).catch(this.report);
          }
        }
      } else if (target) {
        this.#recheck = undefined;
        if (
          current &&
          next.state === 'released' &&
          next.displayId === current.displayId &&
          !this.#lastVisibility &&
          !this.#awaitingRecall
        )
          this.onReleased?.(this.#view);
        await this.#retire(scope, target);
      }
    } catch (error) {
      if (scope !== this.#scope || this.#stopped) return;
      const grant = this.#view.display ?? this.#recheck?.grant;
      if (grant) {
        const tries = this.#recheck?.retries ?? 0;
        const load = this.#load;
        // Silence locally now. An unscoped poll cannot recover a released
        // display, while an active one can still restore its snapshot.
        this.#set({ opening: 'recovering' });
        if (this.#view.display && !(await this.#retire(scope, grant.displayId, true))) return;
        if (!this.#owns(scope)) return;
        if (load?.signal.aborted || this.#stopped) {
          await this.#confirmStop({ scope, displayId: grant.displayId, retries: 0 });
          return;
        }
        if (tries >= maxRetries || !temporary(error)) {
          this.#recheck = undefined;
          this.report(stopWarning);
          return;
        }
        this.#recheck = { grant, retries: tries + 1 };
        return;
      }
      const reason = error instanceof Error ? error.message : String(error);
      const message =
        reason === 'local-app-operation-unsupported'
          ? '当前 Nimi 版本尚不支持桌面接收。请更新 Nimi 并重新打开，或先在本机预览。'
          : reason;
      if (this.#connectionIssue !== message) this.report(message);
      this.#connectionIssue = message;
    } finally {
      if (this.#owns(scope) && !this.#stopped) {
        if (!this.#recheck && this.#view.opening === 'recovering') this.#set({ opening: undefined });
        this.#poller = setTimeout(() => void this.#poll(scope, client), 450);
      }
    }
  }

  async #admit(request: Display, scope: NimiAppScope, client: Receiver, epoch: number, hideRevision: number) {
    const { displayId } = request;
    if (request.state === 'prepare' && this.#lastActivation === displayId) return;
    const old = this.#view.display?.displayId ?? this.#recheck?.grant.displayId;
    this.#load?.abort();
    const preparation = new AbortController();
    this.#load = preparation;
    const { signal } = preparation;
    let candidate: Stage | undefined;
    let active = request.state === 'active';
    const restoring = active && old === displayId;
    let pending: 'reject' | 'release' = 'reject';
    this.#set({ opening: restoring ? 'recovering' : 'handoff', error: '' });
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
      let next: Display | undefined;
      if (active) next = request;
      else {
        this.#lastActivation = displayId;
        pending = 'release';
        try {
          next = await client.receive({ action: 'activate', displayId });
        } catch (error) {
          if (!this.#owns(scope) || signal.aborted) throw error;
          if (accessDenied(error)) throw error;
        }
        if (!sameGrant(next, request)) {
          signal.throwIfAborted();
          if (!this.#owns(scope)) throw new Error('本次展示授权已结束');
          // Activation may have replaced the old display already. Silence
          // it before reading the exact grant. Never send Activate twice.
          this.#audio.stop();
          const [check] = await Promise.all([
            client.receive({ action: 'poll', displayId }),
            this.call?.close(),
            this.#view.recording === 'idle' ? undefined : this.input?.cancel(),
          ]);
          if (check.state === 'prepare' && check.displayId === displayId) pending = 'reject';
          next = check;
        }
      }
      signal.throwIfAborted();
      if (!this.#owns(scope) || !sameGrant(next, request)) {
        throw new Error('指定的伙伴或作品已不可用，请从 Home 重新选择');
      }
      active = true;
      this.#recheck = undefined;
      if (!restoring) await this.#retire(scope, old !== displayId ? old : undefined);
      signal.throwIfAborted();
      const lease = new AbortController();
      this.#lease = lease;
      // A reconnect to the exact grant keeps its consumed voice tickets.
      if (old !== displayId) this.#order = new SpeechOrder();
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
        {
          writes: this.#draftWrites,
          unsaved: this.#unsavedDrafts,
          isCurrent: () => this.#scope === scope && !scope.signal.aborted,
        },
      );
      this.input = new VoiceInput(
        createBrowserAppConversationHostPort().voiceInput,
        scope.client.conversation,
        bound,
        (recording, interruption) => {
          if (lease.signal.aborted) return;
          if (recording === 'requesting' && this.#recordingError) this.dismiss();
          this.#set({ recording });
          if (interruption) this.report(interruption);
        },
      );
      void this.chat.open().catch((error) => {
        if (!lease.signal.aborted) this.report(error);
      });
      // A new selection can recall a hidden window, but a later hide
      // during loading or release wins. Retiring the old grant changes
      // the visibility epoch even when the user did not hide the panel.
      const recall = restoring
        ? next.recall && !this.#pause && epoch === this.#visibilityEpoch
        : hideRevision === this.#hideRevision;
      if (recall) {
        this.#awaitingRecall = restoring || !this.#view.visible;
        window.avatarWindow.control('recall', hideRevision);
      }
      if (this.#view.visible) this.#watchAppearance();
      // The next poll reconciles any outstanding pause on the restored
      // grant. Keep its heartbeat live while the earlier report settles.
      if (!this.#awaitingRecall && !this.#pause) {
        if (restoring && this.#lastVisibility) void this.#visibility().catch(this.report);
        else await this.#visibility();
      }
    } catch (error) {
      candidate?.dispose();
      if (!this.#owns(scope)) return;
      if (active) {
        this.#recheck = undefined;
        if (signal.aborted) {
          // stop() already owns any installed stage. A late activation
          // that never mounted has no media of its own to close.
          if (candidate) await this.#confirmStop({ scope, displayId, retries: 0 });
          return;
        }
        const installed = this.#view.display?.displayId;
        await this.#retire(scope, installed ?? displayId);
        if (installed && installed !== displayId) await this.#confirmStop({ scope, displayId, retries: 0 });
      } else if (pending === 'release') {
        // Never mounted. Abandon only this candidate, even when the poll
        // was pre-empted by a newer prepare for a different partner.
        const denied = accessDenied(error);
        if (!denied && !(await this.#confirmStop({ scope, displayId, retries: 0 }))) return;
        if (!signal.aborted && this.#owns(scope)) {
          this.report(
            denied
              ? '未获本次展示授权。请在 Nimi Home 重新选择。'
              : '未能确认新的展示，本次切换已取消。请从 Nimi Home 重新选择。',
          );
        }
        return;
      } else await client.receive({ action: 'reject', displayId }).catch(() => {});
      if (!signal.aborted && this.#owns(scope)) this.report(error);
    } finally {
      if (this.#load === preparation) this.#set({ opening: this.#recheck ? 'recovering' : undefined });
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

  #show(stage: Stage, display?: Display, preview?: View['preview']) {
    this.stage?.dispose();
    this.stage = stage;
    if (preview) {
      stage.actor.onMotionChange = (motionPlaying) => {
        if (stage === this.stage) this.#set({ motionPlaying, canSmile: stage.actor.canSmile });
      };
    }
    stage.mount(this.#target, this.#audio.mouth);
    if (!this.#view.visible) stage.pause();
    this.#set({
      display,
      preview,
      notes: stage.actor.notices,
      mouthNotice: stage.actor.mouthNotice,
      canSmile: stage.actor.canSmile,
      motionPlaying: stage.actor.playing,
      hasMotion: Boolean(stage.actor.clip || stage.actor.onListen),
    });
  }

  async endPreview() {
    if (this.#view.preview && (!this.#view.opening || this.#view.opening === 'preview')) await this.stop();
  }

  async preview(files: File[] | 'self') {
    if (this.#view.display || this.#view.opening) return;
    const load = new AbortController();
    this.#load = load;
    this.#set({ opening: 'preview', error: '' });
    try {
      if (files === 'self') {
        const cat = await Stage.prepare('self');
        if (load.signal.aborted) cat.dispose();
        else this.#show(cat, undefined, { name: '奶糖' });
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
      else
        this.#show(stage, undefined, {
          name: body.name,
          motion: motions[0]?.name,
          vrm: stage.actor.vrm?.meta.metaVersion === '1' ? body : undefined,
        });
    } catch (reason) {
      if (!load.signal.aborted) this.report(reason);
    } finally {
      if (this.#load === load) this.#set({ opening: undefined });
    }
  }

  #allowAutoplay() {
    return this.#view.visible && !this.#view.muted && !this.call && !this.#pause;
  }

  #speech(display: Display, client: Receiver) {
    const signal = this.#lease?.signal;
    if (!signal) return;
    const previous = this.#view.display;
    if (this.#quietWrites.has(display.agentHandle)) {
      // Discard tickets observed while silencing. When resuming, wait
      // for a fresh poll instead of consuming the first new reply.
      if (!previous?.quiet) this.#order.observe(display, false);
      return;
    }
    const { changed, play } = this.#order.observe(display, this.#allowAutoplay());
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
          const actual = await this.#readDisplay(client, displayId);
          return (
            !signal.aborted &&
            this.#allowAutoplay() &&
            sameGrant(actual, display) &&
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
    const receiver = this.#receiver;
    if (!display || !receiver) return;
    if (value && !this.call && !this.#audio.manual) this.#audio.stop();
    const { agentHandle } = display;
    const writes = this.#quietWrites;
    const send = (writes.get(agentHandle) ?? Promise.resolve()).then(async () => {
      if (writes !== this.#quietWrites || this.#stopped) return;
      const { quiet } = await receiver.request({ action: 'quiet', agentHandle, quiet: value });
      const current = this.#view.display;
      if (writes === this.#quietWrites && current?.agentHandle === agentHandle)
        this.#set({ display: { ...current, quiet } });
    });
    const settled = send.catch(() => {});
    writes.set(agentHandle, settled);
    try {
      await send;
    } finally {
      if (writes.get(agentHandle) === settled) writes.delete(agentHandle);
    }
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

  async #visibility(retry?: PauseReport) {
    const { display, visible, muted } = this.#view;
    const action = !visible ? 'hidden' : muted || this.call ? 'muted' : 'visible';
    const receiver = this.#receiver;
    if (!receiver || (!display && this.#view.opening !== 'recovering')) return;
    // Only a confirmed pause cancels the old Runtime ticket. A quick
    // unmute must neither play it locally nor bypass a failed report.
    const pause = retry ?? (action !== 'visible' ? { action, retries: 0 } : undefined);
    if (pause) this.#pause = pause;
    if (!display) return;
    const lease = this.#lease;
    this.#visibilityEpoch++;
    const send = (this.#lastVisibility ?? Promise.resolve()).then(async () => {
      if (!lease || lease.signal.aborted) return;
      if (pause) {
        try {
          const result = await receiver.receive({ action: pause.action, displayId: display.displayId });
          if (!sameGrant(result, display) || result.canPlay) throw new Error(pauseWarning);
        } catch (error) {
          if (this.#pause !== pause) return;
          if (!temporary(error)) pause.retries = maxRetries;
          throw new Error(pauseWarning);
        }
        if (lease.signal.aborted || this.#pause !== pause) return;
        // A poll made before this acknowledgement can carry a revoked voice.
        this.#pause = undefined;
        this.#visibilityEpoch++;
        if (this.#view.error === pauseWarning) this.dismiss();
      }
      if (action === 'visible' && !this.#pause)
        await receiver.receive({ action, displayId: display.displayId });
    });
    const settled = send.catch(() => {});
    this.#lastVisibility = settled;
    try {
      await send;
    } catch (error) {
      if (!lease?.signal.aborted) throw error;
    } finally {
      if (this.#lastVisibility === settled) this.#lastVisibility = undefined;
    }
  }

  visible = (visible: boolean, _cursor: unknown, hideRevision: number) => {
    if (this.#stopped) return;
    const hiddenAgain = !visible && hideRevision !== this.#hideRevision;
    this.#hideRevision = hideRevision;
    const recall = this.#awaitingRecall;
    this.#awaitingRecall = false;
    if (!this.#view.display && (hiddenAgain || visible !== this.#view.visible)) this.#visibilityEpoch++;
    if (visible === this.#view.visible) {
      // A lock while already hidden must still clear an outstanding recall.
      if (recall || hiddenAgain) void this.#visibility().catch(this.report);
      return;
    }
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

  async #retire(scope?: NimiAppScope, displayId?: string, recheck = false) {
    this.#lease?.abort();
    if (!recheck) {
      this.#pause = undefined;
      this.#lastVisibility = undefined;
    }
    this.#visibilityEpoch++;
    this.#awaitingRecall = false;
    this.#appearance?.abort();
    this.#audio.stop();
    this.chat?.close();
    this.chat = undefined;
    this.stage?.dispose();
    this.stage = undefined;
    // Replace the session view so optional fields from the previous grant
    // cannot survive release or be reused by the next poll.
    const { visible, muted, opening } = this.#view;
    this.#view = { ...emptyView, visible, muted, opening };
    if (!this.#stopped) this.#notify(this.#view);
    let capture = this.input;
    let call = this.call;
    this.input = undefined;
    this.call = undefined;
    const finishMedia = async () => {
      const settled = await Promise.allSettled([
        capture?.cancel().then(() => {
          capture = undefined;
        }),
        call?.close().then(() => {
          call = undefined;
        }),
      ]);
      const failures = settled.filter((item) => item.status === 'rejected');
      if (failures.length) throw (failures.find((item) => !temporary(item.reason)) ?? failures[0]).reason;
    };
    const stop =
      scope && displayId
        ? this.#confirmStop({ scope, displayId, finishMedia, retries: 0 }, recheck)
        : finishMedia().then(() => true);
    this.#release = stop;
    try {
      return await stop;
    } finally {
      if (this.#release === stop) this.#release = undefined;
    }
  }

  async refresh() {
    this.#watchAppearance();
    await this.chat?.refresh();
  }
  async stop() {
    this.#set({ opening: undefined });
    const id = this.#view.display?.displayId ?? this.#recheck?.grant.displayId;
    this.#recheck = undefined;
    this.#load?.abort();
    await this.#retire(this.#scope, id);
  }

  async dispose() {
    this.#stopped = true;
    this.#retryStops = undefined;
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
      this.#unsavedDrafts.clear();
      this.#scope = undefined;
    }
  }
}

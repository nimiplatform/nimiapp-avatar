import '@nimiplatform/app-shell/runtime';
import { waitForNimiShell, getNimiShell } from '@nimiplatform/app-shell';
import { createRoot } from 'react-dom/client';
import { useState, useRef, useEffect, useLayoutEffect, useMemo, useEffectEvent } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  AudioLines,
  Check,
  ChevronDown,
  Ellipsis,
  FileUp,
  FileAudio,
  Hand,
  History,
  MessageCircle,
  Mic,
  Moon,
  Phone,
  PhoneOff,
  Play,
  Smile,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { ControlAction } from '../src-electron/control-actions.ts';
import { PartnerPicker } from './partner-picker.tsx';
import { UnconfirmedSubmission } from './conversation.ts';
import { Companion, emptyView, type View } from './session.ts';
import { captionLines, latestReadableId } from './captions.ts';
import { callStatus, speechAction, type CallLimit } from './call.ts';
import { bindPointer } from './native.ts';
import { openHistory } from './chat-layout.ts';
import './style.css';

const native = window.avatarWindow;
const root = createRoot(document.querySelector('#app')!);
const companion = new Companion(document.querySelector('#stage')!, (view) =>
  root.render(<Panel view={view} />),
);
const run = (operation: Promise<unknown> | undefined) => {
  void operation?.catch(companion.report);
};
const hide = () => native.control('hide');
let closing: Promise<void> | undefined;
const dispose = () => (closing ??= companion.dispose().catch(companion.report));
const pick = (files: FileList | null) => {
  if (files?.length) run(companion.preview([...files]));
};

function Panel({ view }: { view: View }) {
  const [canMoveScreen, setCanMoveScreen] = useState(false);
  const [talk, setTalk] = useState(false);
  const [awaitingHide, setAwaitingHide] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const messageBox = useRef<HTMLInputElement>(null);
  const selection = useRef<[number, number, 'forward' | 'backward' | 'none'] | null>(null);
  const spaceInComposer = useRef(false);
  const [whisper, setWhisper] = useState('');
  const previousReply = useRef<string | undefined>(undefined);
  useEffect(() => native.observeScreenMove(setCanMoveScreen), []);
  const [pinned, setPinned] = useState(true);
  const [smile, setSmile] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [confirm, setConfirm] = useState<'call' | { messageId: string } | null>(null);
  const [history, setHistory] = useState(false);
  const [limit, setLimit] = useState<CallLimit>(0);
  const liveCaption = useRef<HTMLDivElement>(null);
  const [captionOverflow, setCaptionOverflow] = useState(false);
  const tray = useRef<HTMLElement>(null);
  const meter = useRef<HTMLProgressElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const motionFile = useRef<HTMLInputElement>(null);
  const voiceFile = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ file: File; displayId: string } | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const { chat, display, preview, recording, call } = view;
  const { projection, pending } = chat;
  const conversation = companion.chat;
  const [receiptIssue, setReceiptIssue] = useState('');
  const runChat = (operation?: Promise<void>) => {
    setReceiptIssue('');
    void operation?.catch((error) => {
      if (conversation !== companion.chat) return;
      if (error instanceof UnconfirmedSubmission) setReceiptIssue(error.message);
      else companion.report(error);
    });
  };
  const speech = call && speechAction(call);
  const turn = projection?.state.textTurnId;
  const latest = latestReadableId(projection);
  const lines = captionLines(
    projection,
    history,
    view.playing ? { messageId: view.reading, turnId: display?.voiceTurnRef } : undefined,
  );
  const inFlight = recording !== 'idle';
  const notice = !!confirm || !!upload;
  const showTranscript =
    !!display &&
    talk &&
    view.visible &&
    !call &&
    confirm !== 'call' &&
    !upload &&
    !inFlight &&
    (!pending || chat.sending) &&
    lines.length > 0;

  const active = Boolean(preview || display);
  const opening = !!view.opening;
  const receiving = view.opening === 'handoff' || view.opening === 'recovering';
  const inputDisabled =
    chat.status !== 'ready' ||
    (!!pending && !chat.sending) ||
    inFlight ||
    !!call ||
    notice ||
    opening;

  useLayoutEffect(() => {
    const controls = tray.current!;
    const reserve = () => {
      const bottom = Math.ceil(window.innerHeight - controls.getBoundingClientRect().top) + 6;
      document.documentElement.style.setProperty('--tray-height', bottom + 'px');
    };
    const observer = new ResizeObserver(reserve);
    observer.observe(controls);
    window.addEventListener('resize', reserve);
    reserve();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', reserve);
    };
  }, []);

  useLayoutEffect(() => {
    setTalk(false);
    setChoosing(false);
    setWhisper('');
    previousReply.current = undefined;
    setReceiptIssue('');
    setConfirm(null);
    setUpload(null);
    setHistory(false);
  }, [display?.displayId, preview, view.visible]);
  useEffect(() => {
    setSmile(false);
    setPortrait(false);
  }, [companion.stage]);

  // A focused reply opens at its first sentence. Progress ticks and
  // unrelated updates move neither it nor the reader's history position.
  const compact = history ? undefined : lines.at(-1);
  const reading = compact?.reading ? compact.key : undefined;
  const firstKey = history ? undefined : lines[0]?.key;
  const bookmark = useRef<{ line: Element; offset: number } | null>(null);
  const followLatest = useRef(true);
  const rememberReading = () => {
    const pane = transcript.current;
    if (history || !pane?.firstElementChild) return;
    if (!reading) {
      followLatest.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 1;
    } else if (pane.scrollTop > 0 || bookmark.current)
      bookmark.current = {
        line: pane.firstElementChild,
        offset: pane.getBoundingClientRect().top - pane.firstElementChild.getBoundingClientRect().top,
      };
  };
  useLayoutEffect(() => {
    const pane = transcript.current;
    const saved = bookmark.current;
    bookmark.current = null;
    if (!pane) return;
    pane.style.height = '';
    if (history) return openHistory(pane);
    if (reading) {
      pane.scrollTop = 0;
    } else if (saved && pane.lastElementChild === saved.line) {
      // The user's message was inserted above the same reply. Account for
      // the actual line wrapping and any scroll anchoring by the browser.
      pane.scrollTop +=
        saved.line.getBoundingClientRect().top - pane.getBoundingClientRect().top + saved.offset;
    } else pane.scrollTop = pane.scrollHeight;

    // Width, font metrics and streaming text can change wrapping without a
    // new message. Keep the tail visible only if the reader stayed there.
    if (!reading) rememberReading();
    const resize = new ResizeObserver(() => {
      // Empty space around a short bubble lets clicks through to the desktop.
      // Only an overflowing pane needs to catch its scrollbar and wheel.
      pane.toggleAttribute('data-scrollable', pane.scrollHeight > pane.clientHeight);
      if (!reading && followLatest.current) pane.scrollTop = pane.scrollHeight;
    });
    resize.observe(pane);
    for (const line of pane.children) resize.observe(line);
    return () => resize.disconnect();
  }, [showTranscript, display?.displayId, history, reading, firstKey, compact?.key]);

  useEffect(() => {
    if (!view.playing || call) return;
    const timer = window.setInterval(() => {
      if (!meter.current) return;
      const progress = companion.progress;
      if (progress === null) meter.current.removeAttribute('value');
      else meter.current.value = progress;
    }, 120);
    return () => window.clearInterval(timer);
  }, [view.playing, !!call]);

  // Agent text has no cue times. Appending it must not advance the reader
  // ahead of the audio or override a manually chosen reading position.
  useLayoutEffect(() => {
    const pane = liveCaption.current;
    if (!pane) return;
    const measure = () => setCaptionOverflow(pane.scrollHeight > pane.clientHeight);
    const resize = new ResizeObserver(measure);
    resize.observe(pane);
    measure();
    return () => resize.disconnect();
  }, [call?.caption]);

  const open = () => picker.current?.click();
  useEffect(() => {
    if (call && view.visible) setTalk(true);
  }, [!!call, view.visible]);
  const openChat = () => {
    if (!display) return;
    setChoosing(false);
    setWhisper('');
    setTalk(true);
    messageBox.current?.focus();
  };
  const fold = async () => {
    setConfirm(null);
    setUpload(null);
    if (call) await companion.closeCall();
    if (companion.call) return;
    if (inFlight) await companion.input?.cancel();
    setTalk(false);
    setHistory(false);
    if (document.hasFocus() && companion.chat === conversation)
      companion.stage?.canvas.focus({ preventScroll: true });
  };
  const toggleSmile = () => {
    companion.stage?.actor.setEmotion(smile ? '' : 'happy');
    setSmile(!smile);
  };
  const stage = companion.stage;
  const scope = companion.scope;
  // Rotate the local console owner even when a new display uses the same
  // model. A queued command must never act on the next partner.
  const generation = useMemo(
    () => crypto.randomUUID(),
    [stage, scope, display?.displayId, view.visible, choosing],
  );
  const busy = !!call || inFlight || chat.sending || opening || choosing;
  const disconnected = chat.status === 'error';
  useLayoutEffect(() => {
    native.setControls(generation, {
      active: active && !choosing,
      display: !!display && !choosing,
      portrait,
      pinned,
      multiScreen: canMoveScreen,
      quiet: !!display?.quiet,
      muted: view.muted,
      motion: view.hasMotion,
      busy,
      call: !!call,
      limitedMouth: !!view.mouthNotice,
      disconnected,
    });
  }, [
    generation,
    active,
    !!display,
    portrait,
    pinned,
    canMoveScreen,
    display?.quiet,
    view.muted,
    view.hasMotion,
    busy,
    !!call,
    !!view.mouthNotice,
    disconnected,
  ]);
  // External release ends the stage, but says nothing about the reason.
  // Keep any UI already in use. Don't flash the user's partner list on
  // the desktop while the native window checks focus and its controls.
  const released = useEffectEvent((lastView: View) => {
    if (lastView !== view || !view.visible || talk || busy || inputDisabled) return;
    if (chat.saving || chat.unsaved || chat.refusal || receiptIssue || view.error) return;
    if (turn || view.playing || whisper || stage?.actor.playing) return;
    if (document.activeElement === getNimiShell() || tray.current?.closest('[inert]')) return;
    setAwaitingHide(true);
    native.control('hide-idle');
  });
  const handleControl = useEffectEvent((owner: string, command: ControlAction) => {
    if (
      owner !== generation ||
      !view.visible ||
      stage !== companion.stage ||
      scope !== companion.scope ||
      scope?.signal.aborted ||
      conversation !== companion.chat
    )
      return;
    switch (command) {
      case 'center':
        getNimiShell()?.openCenter();
        break;
      case 'switch':
        if (display && !busy) setChoosing(true);
        break;
      case 'portrait':
        if (stage) {
          stage.portrait(!portrait);
          setPortrait(!portrait);
        }
        break;
      case 'pin':
        native.control(pinned ? 'unpin' : 'pin');
        setPinned(!pinned);
        break;
      case 'smaller':
      case 'larger':
      case 'next-screen':
        native.control(command);
        break;
      case 'hide':
        hide();
        break;
      case 'quit':
        native.control('quit');
        break;
      case 'motion':
        if (display && view.hasMotion) stage?.actor.play();
        break;
      case 'quiet':
        if (display) run(companion.quiet(!display.quiet));
        break;
      case 'mute':
        if (display) run(companion.mute(!view.muted));
        break;
      case 'refresh':
        if (display && disconnected) run(companion.refresh());
        break;
      case 'stop':
        if (display && !busy) run(companion.stop());
        break;
    }
  });
  const cancelChoice = () => {
    setChoosing(false);
    if (!talk && document.hasFocus()) stage?.canvas.focus({ preventScroll: true });
  };
  const action = useEffectEvent((kind: 'tap' | 'controls' | 'center') => {
    if (kind === 'center') {
      getNimiShell()?.openCenter();
      return;
    }
    if (kind === 'controls') {
      native.openControls(false);
      return;
    }
    if (choosing) {
      cancelChoice();
      return;
    }
    if (preview && receiving) return;
    if (display) openChat();
    else if (view.hasMotion) companion.stage?.actor.play({ fromRest: true });
    else if (view.canSmile) toggleSmile();
    else native.openControls(true);
  });
  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.target === document.querySelector('nimi-shell')
    )
      return;
    if ((event.ctrlKey || event.metaKey) && event.key === ',') {
      event.preventDefault();
      native.openControls(true);
      return;
    }
    if (event.key !== 'Escape' || !active || choosing) return;
    event.preventDefault();

    if (confirm) {
      setConfirm(null);
      return;
    }
    if (upload) {
      setUpload(null);
      return;
    }
    if (history && showTranscript) {
      setHistory(false);
      return;
    }
    if (talk) {
      run(fold());
      return;
    }
    if (preview) run(companion.endPreview());
  });
  const pendingMenu = useRef<'controls' | 'center' | undefined>(undefined);
  const showMenu = useEffectEvent((command: 'controls' | 'center') => {
    if (!view.visible) {
      pendingMenu.current = command;
      return;
    }
    if (command === 'controls') native.openControls(true);
    else action(command);
  });
  // Native Show may reach the renderer just before React commits the new
  // owner. Publish that owner's controls first, then honor the menu click.
  useLayoutEffect(() => {
    if (view.visible && pendingMenu.current) {
      const command = pendingMenu.current;
      pendingMenu.current = undefined;
      showMenu(command);
    }
  }, [view.visible]);
  useEffect(() => {
    companion.onReleased = (last) => released(last);
    const stopVisibility = native.observe(() => setAwaitingHide(false));
    const unsubscribe = native.observeMenu((command) => {
      if (command === 'quit') void dispose().then(() => native.control('quit-ready'));
      else showMenu(command);
    });
    const stopControls = native.observeControlAction((owner, command) => handleControl(owner, command));
    const key = (event: KeyboardEvent) => keyboard(event);
    window.addEventListener('keydown', key);
    return () => {
      companion.onReleased = undefined;
      stopVisibility();
      unsubscribe();
      stopControls();
      window.removeEventListener('keydown', key);
    };
  }, []);
  useLayoutEffect(() => {
    const stage = companion.stage;
    if (!stage) return;
    stage.canvas.tabIndex = choosing ? -1 : 0;
    stage.canvas.setAttribute('role', 'button');
    stage.canvas.setAttribute(
      'aria-label',
      display
        ? '和' + display.displayName + '聊天'
        : view.hasMotion
          ? '播放倾听'
          : view.canSmile
            ? '微笑'
            : '控制台',
    );
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if ([' ', 'Enter', 'ContextMenu'].includes(event.key) || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        if (event.repeat) return;
        spaceInComposer.current = false;
        if (event.key === 'Enter' || event.key === ' ') action('tap');
        else native.openControls(true);
      }
    };
    stage.canvas.addEventListener('keydown', key);
    stage.onPress = (kind) => action(kind);
    return () => {
      stage.canvas.removeEventListener('keydown', key);
      stage.onPress = undefined;
    };
  }, [companion.stage, display?.displayId, view.hasMotion, view.canSmile, choosing]);
  useLayoutEffect(() => {
    selection.current = null;
  }, [conversation, chat.text]);
  useLayoutEffect(() => {
    const box = messageBox.current;
    if (!box || !talk || choosing || inputDisabled || !view.visible || !document.hasFocus()) return;
    box.focus({ preventScroll: true });
    if (selection.current) box.setSelectionRange(...selection.current);
  }, [talk, inputDisabled, choosing, view.visible]);
  useLayoutEffect(() => {
    const stage = document.getElementById('stage')!;
    stage.dataset.mode = preview ? 'preview' : talk ? 'chat' : 'companion';
  }, [preview, talk]);
  // Do not replay history on launch or recall. A new completed answer gets
  // one short caption, and its full text stays available in the conversation.
  useEffect(() => {
    if (!display || !projection || !view.visible) return;
    const last = projection.messages.findLast((m) => m.role === 'assistant' && !m.partial);
    const id = last?.messageId ?? '';
    const previous = previousReply.current;
    previousReply.current = id;
    if (previous === undefined || previous === id || talk || !last) return;
    setWhisper(last.parts.map((part) => (part.kind === 'text' ? part.text : '[图片]')).join(''));
  }, [display?.displayId, projection, talk, view.visible]);
  useEffect(() => {
    if (!whisper || view.playing) return;
    const timer = window.setTimeout(() => setWhisper(''), 6500);
    return () => window.clearTimeout(timer);
  }, [whisper, view.playing]);

  return (
    <>
      <input
        type="file"
        multiple
        hidden
        accept=".vrm,.vrma,.glb"
        ref={picker}
        aria-label="选择身体和动作"
        onChange={(e) => {
          pick(e.currentTarget.files);
          e.currentTarget.value = '';
        }}
      />

      {display && (
        <input
          type="file"
          hidden
          key={display.displayId}
          accept="audio/*"
          ref={voiceFile}
          aria-label="选择录音文件"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) setUpload({ file, displayId: display.displayId });
            event.currentTarget.value = '';
          }}
        />
      )}
      {view.visible && !awaitingHide && !receiving && (!active || choosing) && (
        <PartnerPicker
          key={companion.scope?.viewKey}
          scope={companion.scope}
          busy={opening}
          controls={() => native.openControls(true)}
          preview={
            !active ? (kind) => (kind === 'file' ? open() : run(companion.preview('self'))) : undefined
          }
          cancel={active ? cancelChoice : hide}
        />
      )}
      {view.visible && display && !talk && !choosing && (
        <div className="quick" data-panel>
          <button title="聊天" aria-label="聊天" onClick={openChat}>
            <MessageCircle />
          </button>
          <button title="控制台" aria-label="控制台" onClick={() => native.openControls(true)}>
            <Ellipsis />
          </button>
        </div>
      )}
      {view.visible && preview && (
        <div data-panel className="preview-bar glass">
          <button
            disabled={receiving}
            onClick={() => run(companion.endPreview())}
            aria-label="返回选择伙伴"
            title="返回选择伙伴"
          >
            <ArrowLeft />
          </button>
          <div className="preview-title">
            <b title={preview.motion ?? preview.name}>{preview.motion ?? preview.name}</b>
            <small>{preview.motion ? '预览 · ' + preview.name : '本地预览'}</small>
          </div>
          {preview.vrm && (
            <>
              <input
                type="file"
                ref={motionFile}
                hidden
                accept=".vrma"
                aria-label="选择配套的 VRMA 动作"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file && preview.vrm) run(companion.preview([preview.vrm, file]));
                }}
              />
              <button
                className="preview-change"
                disabled={opening}
                onClick={() => motionFile.current?.click()}
              >
                {preview.motion ? '换动作' : '加动作'}
              </button>
            </>
          )}
          <button onClick={() => native.openControls(true)} aria-label="控制台" title="控制台">
            <Ellipsis />
          </button>
        </div>
      )}
      <section ref={tray} className="bottom" inert={choosing}>
        {opening && (
          <p data-panel role="status" className="glass message">
            {view.opening === 'recovering' ? '正在重新连接伙伴…' : '正在打开形象…'}
          </p>
        )}
        {view.error && (
          <div data-panel className="glass message warning" role="alert">
            <span>{view.error}</span>
            <button aria-label="关闭提示" onClick={companion.dismiss}>
              <X />
            </button>
          </div>
        )}

        {preview && view.visible && (
          <div data-panel className="glass panel preview-panel" inert={receiving}>
            <div className="row">
              {view.hasMotion && (
                <button onClick={() => companion.stage?.actor.play({ fromRest: true })}>
                  <Play />
                  {view.motionPlaying ? '重播' : '倾听'}
                </button>
              )}
              {view.motionPlaying && (
                <button
                  aria-label="停止动作"
                  title="停止动作"
                  onClick={() => companion.stage?.actor.stop()}
                >
                  <Square />
                </button>
              )}
              {view.canSmile && (
                <button aria-pressed={smile} onClick={toggleSmile}>
                  <Smile />
                  微笑
                </button>
              )}
              <button onClick={open} disabled={opening}>
                <FileUp />
                换作品
              </button>
            </div>
            {view.notes.map((note) => (
              <small key={note}>{note}</small>
            ))}
          </div>
        )}
        {display && view.visible && !talk && (whisper || view.playing) && (
          <div className="whisper glass" aria-live="polite" data-panel>
            <button onClick={openChat}>
              <span>{whisper || display.displayName + ' · 语音'}</span>
            </button>
            {view.playing && (
              <button aria-label="停止声音" onClick={companion.stopVoice}>
                <Square />
              </button>
            )}
          </div>
        )}
        {display && view.visible && talk && (
          <section className="conversation" aria-label="伙伴对话" data-panel>
            {showTranscript && (
              <div data-panel className={history ? 'captions archive' : 'captions'}>
                <div
                  key={display.displayId}
                  ref={transcript}
                  onScroll={rememberReading}
                  className={history ? 'history' : 'latest'}
                  tabIndex={0}
                  aria-label={history ? '最近对话' : '最新消息'}
                  role="region"
                  aria-live="polite"
                >
                  {lines.map((line) => (
                    <p key={line.key} className={line.role}>
                      {line.role !== 'outcome' && (
                        <b className="sr-only">
                          {line.role === 'user'
                            ? '我'
                            : line.role === 'assistant'
                              ? display.displayName
                              : '应用'}
                        </b>
                      )}
                      {line.text}
                      {line.label && <span className="reply-status">{line.label}</span>}
                    </p>
                  ))}
                </div>
              </div>
            )}
            <div className="composer sheet" data-panel>
              {' '}
              <header>
                <b>{display.displayName}</b>
                {view.muted ? (
                  <span title="本窗口已静音" aria-label="本窗口已静音">
                    <VolumeX />
                  </span>
                ) : (
                  display.quiet && (
                    <span title="伙伴已保持安静" aria-label="伙伴已保持安静">
                      <Moon />
                    </span>
                  )
                )}
                {showTranscript && (
                  <div className="caption-actions">
                    <button
                      title={history ? '收起' : '最近对话'}
                      aria-label={history ? '收起' : '最近对话'}
                      aria-pressed={history}
                      onClick={() => setHistory(!history)}
                    >
                      <History />
                    </button>
                    {view.playing && <progress max={1} ref={meter} aria-label="播放进度" />}
                    {view.playing ? (
                      <button title="停止声音" aria-label="停止声音" onClick={companion.stopVoice}>
                        <Square />
                      </button>
                    ) : (
                      latest && (
                        <button
                          aria-label="朗读"
                          title="朗读"
                          disabled={view.muted || !!upload}
                          onClick={() => setConfirm({ messageId: latest })}
                        >
                          <Volume2 />
                        </button>
                      )
                    )}
                  </div>
                )}
                {!call && !inFlight && !confirm && !upload && !view.playing && (
                  <button
                    title="转写录音文件"
                    aria-label="转写录音文件"
                    disabled={inputDisabled || chat.sending}
                    onClick={() => voiceFile.current?.click()}
                  >
                    <FileAudio />
                  </button>
                )}
                <button aria-label="控制台" title="控制台" onClick={() => native.openControls(true)}>
                  <Ellipsis />
                </button>
                <button
                  title={call ? '挂断并收起' : inFlight ? '取消录音并收起' : '收起聊天'}
                  aria-label={call ? '挂断并收起' : inFlight ? '取消录音并收起' : '收起聊天'}
                  onClick={() => run(fold())}
                >
                  <ChevronDown />
                </button>
              </header>
              <div className="panel" data-panel>
                {view.mouthNotice && (confirm || view.playing) && <small>{view.mouthNotice}</small>}
                {upload && (
                  <div className="notice">
                    <p>
                      将「{upload.file.name}」提交给当前伙伴的转写服务，可能使用云端并计费。最多 6
                      MiB。结果会添加到草稿，检查后再发送。
                    </p>
                    <div className="row">
                      <button autoFocus onClick={() => setUpload(null)}>取消</button>
                      <button
                        className="primary"
                        disabled={
                          inFlight ||
                          !!call ||
                          chat.sending ||
                          !!pending ||
                          upload.displayId !== display.displayId
                        }
                        onClick={() => {
                          run(companion.transcribe(upload.file, upload.displayId));
                          setUpload(null);
                        }}
                      >
                        转写到草稿
                      </button>
                    </div>
                  </div>
                )}
                {chat.unsaved && (
                  <button onClick={() => run(companion.refresh())}>
                    {chat.status === 'loading' ? '草稿没能打开，点击重试' : '尚未保存草稿，点击重试'}
                  </button>
                )}
                {chat.status === 'error' && (
                  <button onClick={() => run(companion.refresh())}>对话已中断，点击重新连接</button>
                )}
                {pending && !chat.sending && (
                  <div className="notice">
                    <p>待核对 · {pending.text}</p>
                    {receiptIssue && <small role="alert">{receiptIssue}</small>}
                    <div className="row">
                      <button onClick={() => runChat(conversation?.reconcile(false))}>只查回执</button>
                      <button onClick={() => runChat(conversation?.reconcile(true))}>按原请求继续</button>
                    </div>
                    <small>若之前未收到，继续会实际发送，可能产生费用。</small>
                  </div>
                )}
                {confirm && (
                  <div className="notice">
                    <h2>{confirm === 'call' ? '开始语音通话？' : '朗读这条回复？'}</h2>
                    <p>
                      {confirm === 'call'
                        ? '确认后连接，接通即开麦并实时传输语音'
                        : '仅在此窗口朗读最近一条回复'}
                      ，可能通过云端处理并计费。{display.quiet ? '这次操作不会解除安静偏好。' : ''}
                    </p>
                    {confirm === 'call' && (
                      <>
                        <fieldset className="call-limit">
                          <legend>本次通话时长（含连接）</legend>
                          {([0, 10, 45] as const).map((seconds) => (
                            <label key={seconds}>
                              <input
                                type="radio"
                                name="duration"
                                checked={seconds === limit}
                                onChange={() => setLimit(seconds)}
                              />
                              {seconds ? seconds + ' 秒' : '不限时'}
                            </label>
                          ))}
                        </fieldset>
                        <small>
                          {limit ? '从确认起计时，到时自动挂断。' : '请在通话结束后挂断。'}
                          挂断不会代你提交本轮语音。实际费用以服务方为准。
                        </small>
                      </>
                    )}
                    <div className="row">
                      <button autoFocus onClick={() => setConfirm(null)}>取消</button>
                      <button
                        className="primary"
                        disabled={
                          view.muted ||
                          inFlight ||
                          !!call ||
                          (confirm !== 'call' && confirm.messageId !== latest)
                        }
                        onClick={() => {
                          if (confirm === 'call') run(companion.beginCall(limit));
                          else run(companion.read(confirm.messageId));
                          setConfirm(null);
                        }}
                      >
                        <Check />
                        确认
                      </button>
                    </div>
                  </div>
                )}
                {call ? (
                  <div className="call-view">
                    <div className="caption-nav">
                      <span>
                        {!call.caption
                          ? '实时通话'
                          : call.caption.role === 'user'
                            ? '我的转写'
                            : '回复文字'}
                      </span>
                      {view.remainingSeconds !== undefined &&
                        view.remainingSeconds > 0 &&
                        call.lifecycle !== 'closing' && (
                          <strong role="timer" aria-label={`距自动挂断还有 ${view.remainingSeconds} 秒`}>
                            剩余 {view.remainingSeconds} 秒
                          </strong>
                        )}
                      {call.caption && captionOverflow && (
                        <>
                          <button
                            onClick={() => {
                              const pane = liveCaption.current;
                              if (pane) pane.scrollTop = 0;
                            }}
                          >
                            回到开头
                          </button>
                          <button
                            onClick={() => {
                              const pane = liveCaption.current;
                              if (pane) pane.scrollTop = pane.scrollHeight;
                            }}
                          >
                            查看最新
                          </button>
                        </>
                      )}
                    </div>
                    <div className="call-copy">
                      <p role="status">{callStatus(call, view.playing, view.remainingSeconds)}</p>
                      {call.caption && (
                        <div
                          key={call.caption.role}
                          ref={liveCaption}
                          className="live-caption"
                          role="region"
                          aria-label={call.caption.role === 'assistant' ? '回复文字' : '我的语音转写'}
                          tabIndex={captionOverflow ? 0 : undefined}
                        >
                          {call.caption.text}
                        </div>
                      )}
                    </div>
                    <div className="row">
                      {speech === 'submit' && (
                        <button className="primary" onClick={() => run(companion.call?.submit())}>
                          <Mic />
                          说完提交
                        </button>
                      )}
                      {speech === 'start' && (
                        <button className="primary" onClick={() => run(companion.call?.startSpeaking())}>
                          <Mic />
                          开始说话
                        </button>
                      )}
                      {call.activeOutputTrackIds.map((id) => (
                        <button
                          key={id}
                          disabled={!!call.operation}
                          onClick={() => run(companion.call?.interrupt(id))}
                        >
                          <Hand />
                          {call.turn === 'completed' ? '停止播放' : '打断'}
                        </button>
                      ))}
                      <button
                        disabled={call.lifecycle === 'closing'}
                        onClick={() => run(companion.closeCall())}
                      >
                        <PhoneOff />
                        {call.lifecycle === 'closing'
                          ? '正在挂断'
                          : call.closeUnconfirmed
                            ? '重试关闭'
                            : call.lifecycle === 'failed' || call.lifecycle === 'closed'
                              ? '返回对话'
                              : '挂断'}
                      </button>
                    </div>
                  </div>
                ) : inFlight ? (
                  <>
                    <div className="row">
                      <button disabled={chat.sending} onClick={() => run(companion.input?.cancel())}>
                        <X />
                        取消
                      </button>
                      <button
                        className="primary"
                        disabled={recording !== 'recording'}
                        onClick={() => {
                          if (conversation && companion.chat === conversation)
                            runChat(
                              companion.input?.finish((text, signal) => conversation.send(text, signal)),
                            );
                        }}
                      >
                        <AudioLines />
                        {recording === 'recording'
                          ? '说完了，转写并发送'
                          : recording === 'requesting'
                            ? '等待授权…'
                            : chat.sending
                              ? '正在提交…'
                              : '正在转写…'}
                      </button>
                    </div>
                    <small>转写和对话可能由云端处理并计费。取消无法撤销已提交的任务。</small>
                  </>
                ) : (
                  <div hidden={notice}>
                    {chat.refusal && <small className="not-sent" role="alert">{chat.refusal}</small>}
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        runChat(conversation?.send());
                      }}
                    >
                      <input
                        placeholder={
                          chat.status === 'loading' ? '正在恢复对话…' : chat.sending ? '可以接着写…' : '说点什么…'
                        }
                        aria-label="消息"
                        ref={messageBox}
                        value={chat.text}
                        disabled={inputDisabled}
                        onSelect={({ currentTarget: input }) => {
                          selection.current = [
                            input.selectionStart!,
                            input.selectionEnd!,
                            input.selectionDirection!,
                          ];
                        }}
                        onKeyDown={(event) => {
                          // A held activation key can follow focus from the character.
                          if (event.key === ' ' && !event.repeat) spaceInComposer.current = true;
                          if (
                            (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing)) ||
                            (event.key === ' ' && event.repeat && !spaceInComposer.current)
                          )
                            event.preventDefault();
                        }}
                        onChange={(event) => conversation?.edit(event.target.value)}
                      />
                      {turn && (
                        <button
                          type="button"
                          className="interrupt"
                          title="打断回复"
                          aria-label="打断回复"
                          onClick={() => run(conversation?.interrupt(turn))}
                        >
                          <Hand />
                          打断
                        </button>
                      )}
                      <button
                        type="button"
                        title="录音"
                        aria-label="录音"
                        disabled={inputDisabled || chat.sending}
                        onClick={() => run(companion.input?.start())}
                      >
                        <Mic />
                      </button>
                      <button
                        type="button"
                        title="通话"
                        aria-label="通话"
                        disabled={inputDisabled || view.muted || chat.sending}
                        onClick={() => {
                          setLimit(0);
                          setConfirm('call');
                        }}
                      >
                        <Phone />
                      </button>
                      <button
                        className="primary"
                        aria-label={chat.sending ? '正在发送' : '发送'}
                        aria-busy={chat.sending}
                        disabled={inputDisabled || !chat.text.trim() || chat.sending}
                      >
                        {chat.sending ? <Ellipsis /> : <ArrowUp />}
                      </button>
                    </form>
                    {!display.quiet && !view.muted && display.autoplay && !display.canPlay && (
                      <small>自动播报已暂停。</small>
                    )}
                  </div>
                )}
              </div>
            </div>{' '}
          </section>
        )}
      </section>
    </>
  );
}
root.render(<Panel view={emptyView} />);
bindPointer(() => companion.stage);
native.observe(companion.visible);
window.addEventListener('pagehide', () => void dispose());
void waitForNimiShell()
  .then((shell) => {
    shell.addEventListener('nimi:scope-change', (event) => companion.connect(event.detail.scope));
    shell.addEventListener('nimi:revoked', () => companion.connect(null));
    companion.connect(shell.scope);
  })
  .catch(companion.report);

import icon from '../assets/app-icon.png';
import '@nimiplatform/app-shell/runtime';
import { waitForNimiShell } from '@nimiplatform/app-shell';
import { createRoot } from 'react-dom/client';
import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import {
  ArrowUp,
  AudioLines,
  Cat,
  Check,
  ChevronDown,
  Ellipsis,
  EyeOff,
  FileUp,
  Focus,
  Hand,
  Mic,
  Minus,
  Moon,
  Phone,
  PhoneOff,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Smile,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Companion, emptyView, type View } from './session.ts';
import { callStatus } from './call.ts';
import { bindPointer } from './native.ts';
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
const exit = () => {
  void companion.dispose().finally(() => native.control('quit'));
};
const pick = (files: FileList | null) => {
  if (files?.length) run(companion.preview([...files]));
};

function Panel({ view }: { view: View }) {
  const [more, setMore] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [smile, setSmile] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [confirm, setConfirm] = useState<'call' | { messageId: string } | null>(null);
  const [history, setHistory] = useState(false);
  const limitChoice = useRef<HTMLInputElement>(null);
  const tray = useRef<HTMLElement>(null);
  const meter = useRef<HTMLProgressElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const voiceFile = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ file: File; displayId: string } | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const { chat, display, preview, recording, call } = view;
  const { projection, pending } = chat;
  const messages = projection?.messages ?? [];
  const turn = projection?.state.textTurnId;
  const delta = turn ? projection?.transientByTurn[turn]?.text : '';
  const latest = messages.findLast(
    (item) => item.role === 'assistant' && !item.partial && item.parts.some((p) => p.kind === 'text'),
  );
  const spoken = view.playing
    ? messages.findLast(
        (item) =>
          item.role === 'assistant' &&
          (view.reading ? item.messageId === view.reading : item.turnId === display?.voiceTurnRef),
      )
    : undefined;
  const inFlight = recording !== 'idle';
  const active = Boolean(preview || display);
  const inputDisabled =
    chat.status !== 'ready' || !!pending || inFlight || !!call || !!confirm || !!upload || view.busy;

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

  useEffect(() => {
    setMore(false);
    setConfirm(null);
    setUpload(null);
    setHistory(false);
  }, [display?.displayId, preview, view.visible]);
  useEffect(() => {
    setSmile(false);
    setPortrait(false);
  }, [companion.stage]);
  useEffect(() => {
    if (transcript.current && !history) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [projection?.throughSequence, history, view.caption]);

  useEffect(() => {
    if (!view.playing) return;
    const timer = window.setInterval(() => {
      if (!meter.current) return;
      const progress = companion.progress;
      if (progress === null) meter.current.removeAttribute('value');
      else meter.current.value = progress;
    }, 120);
    return () => window.clearInterval(timer);
  }, [view.playing]);

  const open = () => picker.current?.click();
  const button = (
    <button className="primary" disabled={view.busy} onClick={open}>
      <FileUp />
      打开本地作品
    </button>
  );
  const motion = (
    <button
      disabled={!view.hasMotion}
      onClick={() => {
        setMore(false);
        companion.stage?.actor.play();
      }}
    >
      <Play />
      播放倾听
    </button>
  );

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
      <div className="bar glass" data-panel>
        <div className="brand">
          <img src={icon} alt="" />
          <b>{display?.displayName || preview || 'Nimi Avatar'}</b>
        </div>
        {display && <span className="chip">AI 伙伴</span>}
        {preview && <span className="chip">本地预览</span>}
        <button aria-label="隐藏窗口" title="隐藏窗口" onClick={hide}>
          <EyeOff />
        </button>
        <button aria-expanded={more} aria-label="更多操作" title="更多操作" onClick={() => setMore(!more)}>
          {more ? <ChevronDown /> : <Ellipsis />}
        </button>
      </div>
      {more && (
        <div data-panel className="menu glass">
          <div className="row">
            <button aria-label="缩小" onClick={() => native.control('smaller')}>
              <Minus />
            </button>
            <button aria-label="放大" onClick={() => native.control('larger')}>
              <Plus />
            </button>
            <button
              aria-pressed={pinned}
              onClick={() => {
                native.control(pinned ? 'unpin' : 'pin');
                setPinned(!pinned);
              }}
            >
              <Pin />
              置顶
            </button>
          </div>
          {active && (
            <button
              aria-pressed={portrait}
              onClick={() => {
                companion.stage?.portrait(!portrait);
                setPortrait(!portrait);
                setMore(false);
              }}
            >
              <Focus />
              {portrait ? '显示全身' : '查看近景'}
            </button>
          )}
          {display && (
            <>
              <small>
                {display.format === 'glb'
                  ? '二维 GLB · 内含倾听动作'
                  : display.format === 'self'
                    ? '应用自绘形象'
                    : display.hasMotion
                      ? 'VRM + VRMA'
                      : 'VRM'}{' '}
                · 作品修订 {display.revision}
              </small>
              <button aria-pressed={display.quiet} onClick={() => run(companion.quiet(!display.quiet))}>
                <Moon />
                {display.quiet ? '恢复伙伴自动播报资格' : '让伙伴保持安静'}
              </button>
              <small>安静偏好随伙伴跨应用保留。它不会改变窗口静音。</small>
              <button onClick={() => run(companion.mute(!view.muted))}>
                {view.muted ? <Volume2 /> : <VolumeX />}
                {view.muted ? '解除窗口静音' : '仅此窗口静音'}
                {call && !view.muted ? '并挂断' : ''}
              </button>
              {motion}
              <button
                disabled={inputDisabled || chat.sending}
                onClick={() => {
                  setMore(false);
                  voiceFile.current?.click();
                }}
              >
                <FileUp />
                转写录音文件
              </button>
              <button onClick={() => run(companion.refresh())}>
                <RefreshCw />
                重新连接会话
              </button>
            </>
          )}
          {view.notes.map((note) => (
            <small key={note}>{note}</small>
          ))}
          {active && (
            <button onClick={() => run(companion.stop())}>
              <Square />
              {preview ? '结束预览' : '停止显示此伙伴'}
            </button>
          )}
          <button onClick={exit}>
            <X />
            退出 Nimi Avatar
          </button>
        </div>
      )}
      {!active && (
        <section className="welcome glass" data-panel>
          <div className="art">
            <img src={icon} alt="" />
            <i>✦</i>
          </div>
          <h1>让伙伴来到桌面</h1>
          <p>
            在 Nimi Home 或织羽里打开一位伙伴，选择 <b>Nimi Avatar</b>。确认后，这里会显示对方和你们的对话。
          </p>
          <div className="divider">也可以先试试</div>
          {button}
          <button className="secondary" disabled={view.busy} onClick={() => run(companion.preview('self'))}>
            <Cat />
            看看起步形象「奶糖」
          </button>
          <small>
            选择 VRM 身体，可同时选中配套 VRMA。二维请选带倾听动作的
            GLB。预览仅在本机运行，不改变伙伴的作品。
          </small>
        </section>
      )}
      <section ref={tray} className="bottom">
        {view.busy && (
          <p data-panel role="status" className="glass message">
            正在检查作品和实际画面…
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
        {preview && (
          <div data-panel className="glass panel">
            <div className="row">
              {motion}
              <button aria-label="停止动作" onClick={() => companion.stage?.actor.stop()}>
                <Square />
              </button>
              <button
                aria-label="微笑"
                aria-pressed={smile}
                onClick={() => {
                  companion.stage?.actor.setEmotion(smile ? '' : 'happy');
                  setSmile(!smile);
                }}
              >
                <Smile />
              </button>
              <button onClick={open}>
                <FileUp />
                换作品
              </button>
            </div>
            <small>{view.notes.join(' · ') || '拖动身体移动窗口，点击角色播放动作。'}</small>
          </div>
        )}
        {display && view.visible && (
          <>
            {!call && (messages.length > 0 || delta) && (
              <div data-panel className="glass captions">
                <div ref={transcript} className={history ? 'history' : 'latest'} aria-live="polite">
                  {(history ? messages : spoken ? [spoken] : messages.slice(delta ? -1 : -2)).map(
                    (item) => (
                      <p key={item.messageId} className={item.role}>
                        <b>
                          {item.role === 'user'
                            ? '我'
                            : item.role === 'assistant'
                              ? display.displayName
                              : '应用'}
                        </b>
                        {item.parts.map((p) => (p.kind === 'text' ? p.text : '[图片]')).join('')}
                      </p>
                    ),
                  )}
                  {delta && !spoken && (
                    <p>
                      <b>{display.displayName}</b>
                      {delta}
                    </p>
                  )}
                </div>
                <div className="row">
                  <button onClick={() => setHistory(!history)}>{history ? '收起' : '最近对话'}</button>
                  {view.playing && (
                    <progress max={1} ref={meter} aria-label="播放进度" style={{ width: 88 }} />
                  )}
                  {view.playing ? (
                    <button onClick={companion.stopVoice}>
                      <Square />
                      停止声音
                    </button>
                  ) : (
                    latest && (
                      <button
                        disabled={view.muted || !!turn || !!upload}
                        onClick={() => setConfirm({ messageId: latest.messageId })}
                      >
                        <Volume2 />
                        朗读
                      </button>
                    )
                  )}
                </div>
              </div>
            )}
            <div className="glass panel" data-panel>
              {display.format === 'glb' && <small>二维动作已烘焙，口型不跟随实时语音。</small>}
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
              {upload && (
                <div className="notice">
                  <p>
                    将「{upload.file.name}」提交给当前伙伴的转写服务，可能使用云端并计费。最多 6
                    MiB。结果会添加到草稿，检查后再发送。
                  </p>
                  <div className="row">
                    <button onClick={() => setUpload(null)}>取消</button>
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
                <button onClick={() => run(companion.refresh())}>尚未保存草稿，点击重试</button>
              )}
              {chat.status === 'error' && (
                <button onClick={() => run(companion.refresh())}>对话已中断，点击重新连接</button>
              )}
              {pending && !chat.sending && (
                <div className="notice">
                  <p>待核对 · {pending.text}</p>
                  <div className="row">
                    <button onClick={() => run(companion.chat?.reconcile(false))}>只查回执</button>
                    <button onClick={() => run(companion.chat?.reconcile(true))}>按原请求继续</button>
                  </div>
                  <small>若之前未收到，继续会实际发送，可能产生费用。</small>
                </div>
              )}
              {confirm && (
                <div className="notice">
                  <p>
                    {confirm === 'call' ? '连接后开启麦克风' : '仅在此窗口朗读最近一条回复'}
                    ，可能通过云端处理并计费。{display.quiet ? '这次操作不会解除安静偏好。' : ''}
                  </p>
                  {confirm === 'call' && (
                    <>
                      <label className="call-limit">
                        <input ref={limitChoice} type="checkbox" defaultChecked={false} />
                        本次通话最多 10 秒（含连接）
                      </label>
                      <small>
                        限时从确认开始。到时自动挂断，未点「说完提交」的语音将丢弃。实际费用以服务方为准。
                      </small>
                    </>
                  )}
                  <div className="row">
                    <button onClick={() => setConfirm(null)}>取消</button>
                    <button
                      className="primary"
                      disabled={
                        view.muted ||
                        inFlight ||
                        !!call ||
                        (confirm !== 'call' && confirm.messageId !== latest?.messageId)
                      }
                      onClick={() => {
                        if (confirm === 'call') run(companion.beginCall(limitChoice.current?.checked));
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
                <>
                  {view.remainingSeconds !== undefined &&
                    view.remainingSeconds > 0 &&
                    call.lifecycle !== 'closing' && (
                      <strong role="timer">距自动挂断还有 {view.remainingSeconds} 秒</strong>
                    )}
                  <p>{callStatus(call, view.caption, view.remainingSeconds)}</p>
                  <div className="row">
                    {call.lifecycle === 'ready' && (
                      <button
                        disabled={call.capture === 'requesting'}
                        onClick={() => run(companion.call?.speak())}
                      >
                        <Mic />
                        {call.capture === 'active' ? '说完提交' : '开始说话'}
                      </button>
                    )}
                    {call.activeOutputTrackIds.map((id) => (
                      <button key={id} onClick={() => run(companion.call?.interrupt(id))}>
                        打断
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
                </>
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
                      onClick={() =>
                        run(companion.input?.finish((text, signal) => companion.chat!.send(text, signal)))
                      }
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
              ) : confirm === 'call' ? null : (
                <>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      run(companion.chat?.send());
                    }}
                  >
                    <input
                      placeholder={chat.status === 'loading' ? '正在恢复对话…' : '说点什么…'}
                      aria-label="消息"
                      value={chat.text}
                      disabled={inputDisabled}
                      onChange={(event) => companion.chat?.edit(event.target.value)}
                    />
                    <button
                      className="primary"
                      aria-label="发送"
                      disabled={inputDisabled || !chat.text.trim() || chat.sending}
                    >
                      <ArrowUp />
                    </button>
                  </form>
                  <div className="row">
                    <button
                      disabled={inputDisabled || chat.sending}
                      onClick={() => run(companion.input?.start())}
                    >
                      <Mic />
                      录音
                    </button>
                    <button
                      disabled={inputDisabled || view.muted || chat.sending}
                      onClick={() => setConfirm('call')}
                    >
                      <Phone />
                      通话
                    </button>
                    {turn && (
                      <button onClick={() => run(companion.chat?.interrupt(turn))}>
                        <Hand />
                        打断回复
                      </button>
                    )}
                    {display.quiet && <span>安静</span>}
                    {view.muted && <span>窗口静音</span>}
                  </div>
                  {!display.quiet && !view.muted && display.autoplay && !display.canPlay && (
                    <small>当前没有播放资格，已暂停自动播报。</small>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </section>
    </>
  );
}

root.render(<Panel view={emptyView} />);
bindPointer(() => companion.stage);
native.observe(companion.visible);
window.addEventListener('pagehide', () => void companion.dispose());
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') hide();
});
void waitForNimiShell()
  .then((shell) => {
    shell.addEventListener('nimi:scope-change', (event) => companion.connect(event.detail.scope));
    shell.addEventListener('nimi:revoked', () => companion.connect(null));
    companion.connect(shell.scope);
  })
  .catch(companion.report);

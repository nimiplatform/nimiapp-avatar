import { useLayoutEffect, useRef } from 'react';
import {
  ArrowLeftRight,
  Check,
  EyeOff,
  FileAudio,
  Focus,
  Minus,
  Monitor,
  Moon,
  Pin,
  Play,
  Plus,
  Power,
  RefreshCw,
  Settings2,
  UserRound,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { getNimiShell } from '@nimiplatform/app-shell';
import type { Companion, View } from './session.ts';

export function Controls({
  view,
  companion,
  pinned,
  togglePin,
  portrait,
  togglePortrait,
  canMoveScreen,
  choose,
  upload,
  close,
  run,
  exit,
}: {
  view: View;
  companion: Companion;
  pinned: boolean;
  togglePin: () => void;
  portrait: boolean;
  togglePortrait: () => void;
  canMoveScreen: boolean;
  choose: () => void;
  upload: () => void;
  close: () => void;
  run: (task?: Promise<unknown>) => void;
  exit: () => void;
}) {
  const { display, preview, call, chat, recording } = view;
  const sheet = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    sheet.current?.querySelector<HTMLButtonElement>('.close')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (
        !sheet.current ||
        sheet.current.contains(event.target as Node) ||
        event.target === document.querySelector('nimi-shell')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', close);
    };
  }, [close]);
  const control = window.avatarWindow.control;
  const occupied = !!call || recording !== 'idle' || chat.sending || view.busy;
  return (
    <section data-panel role="dialog" aria-label="控制台" className="sheet controls" ref={sheet}>
      <header>
        <h1>{display?.displayName || '控制台'}</h1>
        {display && (
          <button className="switch-partner" disabled={occupied} onClick={choose}>
            <ArrowLeftRight />
            换伙伴
          </button>
        )}
        <button className="close" aria-label="关闭控制台" title="关闭控制台" onClick={close}>
          <X />
        </button>
      </header>
      {(display || preview) && (
        <div className="tools">
          <button onClick={() => control('smaller')} title="缩小" aria-label="缩小">
            <Minus />
          </button>
          <button onClick={() => control('larger')} title="放大" aria-label="放大">
            <Plus />
          </button>
          <button
            aria-pressed={portrait}
            onClick={() => {
              togglePortrait();
              close();
            }}
          >
            <Focus />
            {portrait ? '全身' : '近景'}
          </button>
          <button aria-pressed={pinned} onClick={togglePin}>
            <Pin />
            置顶
          </button>
        </div>
      )}
      {call && (
        <button className="return" onClick={close}>
          返回语音通话
          {view.remainingSeconds !== undefined ? ' · 剩余 ' + view.remainingSeconds + ' 秒' : ''}
        </button>
      )}
      {display && (
        <div className="cluster">
          <button
            className="wide"
            aria-pressed={display.quiet}
            onClick={() => run(companion.quiet(!display.quiet))}
          >
            <Moon />
            <span>
              让伙伴保持安静<small>在所有应用关闭自动播报</small>
            </span>
            {display.quiet && <Check />}
          </button>
          <button onClick={() => run(companion.mute(!view.muted))}>
            {view.muted ? <Volume2 /> : <VolumeX />}
            {view.muted ? '解除静音' : call ? '静音并挂断' : '窗口静音'}
          </button>
          {view.hasMotion && (
            <button
              onClick={() => {
                close();
                companion.stage?.actor.play();
              }}
            >
              <Play />
              播放倾听
            </button>
          )}
          <button disabled={occupied || chat.status !== 'ready' || !!chat.pending} onClick={upload}>
            <FileAudio />
            转写录音
          </button>
          {chat.status === 'error' && (
            <button onClick={() => run(companion.refresh())}>
              <RefreshCw />
              重新连接会话
            </button>
          )}
          {view.notes.map((note) => (
            <small className="wide" key={note}>
              {note}
            </small>
          ))}
        </div>
      )}
      <div className="cluster">
        {canMoveScreen && (
          <button
            onClick={() => {
              control('next-screen');
              close();
            }}
          >
            <Monitor />
            移到下一屏
          </button>
        )}
        <button
          onClick={() => {
            close();
            getNimiShell()?.openCenter();
          }}
        >
          <Settings2 />
          Nimi Center
        </button>

        {display && (
          <button disabled={occupied} onClick={() => run(companion.stop())}>
            <UserRound />
            停止显示
          </button>
        )}
      </div>
      {view.mouthNotice && <small className="model-note">{view.mouthNotice}</small>}
      <div className="cluster">
        <button onClick={() => control('hide')}>
          <EyeOff />
          {call ? '隐藏并挂断' : '隐藏窗口'}
        </button>
        <button onClick={exit}>
          <Power />
          退出应用
        </button>
      </div>
    </section>
  );
}

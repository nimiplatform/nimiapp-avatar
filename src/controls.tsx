import { createRoot } from 'react-dom/client';
import {
  ArrowLeftRight,
  Check,
  EyeOff,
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
import type { ControlAction, ControlSettings } from '../src-electron/control-actions.ts';
import './style.css';

declare global {
  interface Window {
    controls: {
      observe(render: (state: ControlSettings) => void): void;
      act(action: ControlAction): void;
    };
  }
}

const act = window.controls.act;
function Controls({ state: s }: { state: ControlSettings }) {
  return (
    <section className="controls sheet" aria-label="控制台">
      <header>
        <h1>桌面伙伴</h1>
        {s.display && (
          <button className="switch-partner" disabled={s.busy} onClick={() => act('switch')}>
            <ArrowLeftRight />
            换伙伴
          </button>
        )}
        <button aria-label="关闭控制台" title="关闭控制台" onClick={() => act('close')}>
          <X />
        </button>
      </header>
      {s.active && (
        <div className="tools">
          <button aria-label="缩小" title="缩小" onClick={() => act('smaller')}>
            <Minus />
          </button>
          <button aria-label="放大" title="放大" onClick={() => act('larger')}>
            <Plus />
          </button>
          <button onClick={() => act('portrait')}>
            <Focus />
            {s.portrait ? '显示全身' : '查看近景'}
          </button>
          <button aria-pressed={s.pinned} onClick={() => act('pin')}>
            <Pin />
            置顶
          </button>
        </div>
      )}
      {s.display && (
        <div className="cluster">
          <button className="wide" aria-pressed={s.quiet} onClick={() => act('quiet')}>
            <Moon />
            <span>
              让伙伴保持安静<small>在所有应用关闭自动播报</small>
            </span>
            {s.quiet && <Check />}
          </button>
          <button onClick={() => act('mute')}>
            {s.muted ? <Volume2 /> : <VolumeX />}
            {s.muted ? '解除静音' : s.call ? '静音并挂断' : '窗口静音'}
          </button>
          {s.motion && (
            <button onClick={() => act('motion')}>
              <Play />
              播放倾听
            </button>
          )}
          {s.disconnected && (
            <button className="wide" onClick={() => act('refresh')}>
              <RefreshCw />
              重新连接会话
            </button>
          )}
        </div>
      )}
      <div className="cluster">
        {s.multiScreen && (
          <button onClick={() => act('next-screen')}>
            <Monitor />
            移到下一屏
          </button>
        )}
        <button onClick={() => act('center')}>
          <Settings2 />
          Nimi Center
        </button>
        {s.display && (
          <button disabled={s.busy} onClick={() => act('stop')}>
            <UserRound />
            停止显示
          </button>
        )}
      </div>
      {s.limitedMouth && <small className="model-note">当前形象的嘴型不跟随语音。</small>}
      <div className="cluster">
        <button onClick={() => act('hide')}>
          <EyeOff />
          {s.call ? '隐藏并挂断' : '隐藏窗口'}
        </button>
        <button onClick={() => act('quit')}>
          <Power />
          退出应用
        </button>
      </div>
    </section>
  );
}

const root = createRoot(document.querySelector('main')!);
window.controls.observe((state) => root.render(<Controls state={state} />));
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault();
    act('close');
  }
});

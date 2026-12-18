import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Cat,
  ChevronRight,
  CirclePlus,
  Ellipsis,
  FileUp,
  RefreshCw,
  EyeOff,
} from 'lucide-react';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { openDesktopIntent } from '@nimiplatform/app-shell/runtime';
import type { NimiDisplaySelection, NimiLocalAppAgentReference } from '@nimiplatform/sdk/app';
import { requestDesktopDisplay } from '@nimiplatform/kit/features/avatar/headless';

type Partner = NimiLocalAppAgentReference;
type Prompt = { partner: Partner; selection: NimiDisplaySelection; decide: (ok: boolean) => void };

function failure(state: string) {
  switch (state) {
    case 'unsupported':
      return '这个形象暂时无法在这里显示。请到 Nimi Home 换一个形象。';
    case 'invalid-work':
      return '形象文件无法打开。请到 Nimi Home 重新选择作品。';
    case 'timeout':
      return '还没收到显示确认。请查看桌面上的伙伴，再决定是否重试。';
    default:
      return '暂时无法显示。请检查 Nimi Center 的连接，然后再试。';
  }
}

function Portrait({ partner }: { partner: Partner }) {
  const initial = Array.from(partner.displayName)[0];
  return (
    <span className={'portrait-mark tone-' + (initial.codePointAt(0)! % 4)} aria-hidden>
      {initial}
    </span>
  );
}

export function PartnerPicker({
  scope,
  controls,
  preview,
  cancel,
  busy,
}: {
  scope?: NimiAppScope;
  controls: () => void;
  preview?: (kind: 'self' | 'file') => void;
  cancel: () => void;
  busy: boolean;
}) {
  const [partners, setPartners] = useState<readonly Partner[]>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Partner>();
  const [prompt, setPrompt] = useState<Prompt>();
  const decision = useRef<Prompt | undefined>(undefined);
  const current = useRef(false);
  const [refresh, setRefresh] = useState(0);
  const loading = !!selected || busy;
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
      decision.current?.decide(false);
      decision.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (!scope || scope.signal.aborted) return;
    let active = true;
    const load = async () => {
      try {
        const list = await scope.client.agents.listReferences();
        if (active && !scope.signal.aborted) {
          setPartners(list);
          setError('');
        }
      } catch {
        if (active && !scope.signal.aborted) setError('暂时读不到伙伴列表。请检查连接。');
      }
    };
    void load();
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener('focus', load);
    };
  }, [scope, refresh]);
  function answer(ok: boolean) {
    const request = decision.current;
    if (!request) return;
    decision.current = undefined;
    setPrompt(undefined);
    request.decide(ok);
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.target === document.querySelector('nimi-shell')
      )
        return;
      event.preventDefault();
      if (decision.current) answer(false);
      else if (!loading && !preview) cancel();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [loading, cancel, preview]);

  async function choose(partner: Partner) {
    if (!scope || scope.signal.aborted || loading) return;
    setError('');
    setSelected(partner);
    try {
      const target = { agentHandle: partner.agentHandle, here: true } as const;
      const result = await requestDesktopDisplay(
        scope.client.embodiment,
        target,
        (selection) => {
          if (!current.current || scope.signal.aborted) return Promise.resolve(false);
          if (
            !selection.receiverRef ||
            !selection.receivers.some((r) => r.receiverRef === selection.receiverRef)
          ) {
            setError('无法确认要显示的窗口，请重新选择。');
            return Promise.resolve(false);
          }
          return new Promise<boolean>((decide) => {
            const request = { partner, selection, decide };
            decision.current = request;
            setPrompt(request);
          });
        },
        { signal: scope.signal },
      );
      if (!current.current || scope.signal.aborted) return;
      if (result.state === 'visible' || result.state === 'visible-awaiting-release') {
        if (!preview) cancel();
      } else if (result.state !== 'cancelled') setError(failure(result.state));
    } catch {
      if (current.current && !scope.signal.aborted) setError(failure('unavailable'));
    } finally {
      if (current.current) setSelected(undefined);
    }
  }
  async function partnersInHome() {
    try {
      const result = await openDesktopIntent({ intent: { kind: 'open-partners' } });
      if (result.status === 'accepted') return;
    } catch {}
    if (current.current) setError('请在 Nimi Home 的伙伴页添加伙伴。');
  }

  if (prompt) {
    const { partner, selection } = prompt;
    const receiver = selection.receivers.find((r) => r.receiverRef === selection.receiverRef)!;
    return (
      <section data-panel role="dialog" aria-labelledby="show-partner" className="sheet picker consent">
        <Portrait partner={partner} />
        <h1 id="show-partner">让{partner.displayName}来到桌面？</h1>
        <p>{receiver.displayName} 将接收这位伙伴的形象、动作和获准播放的语音。聊天时会打开你们的对话。</p>
        {selection.replacesOther && <p className="consequence">当前窗口里的伙伴将停止显示。</p>}
        {selection.currentReceiver && selection.currentReceiver !== selection.receiverRef && (
          <p className="consequence">同一伙伴在其他窗口的展示和自动播报会停止。</p>
        )}
        <div className="choice">
          <button autoFocus onClick={() => answer(false)}>
            取消
          </button>
          <button className="primary" onClick={() => answer(true)}>
            在这里显示
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="sheet picker" aria-label="选择伙伴" data-panel>
      <header>
        {!preview && (
          <button aria-label="返回" onClick={cancel} disabled={loading}>
            <ArrowLeft />
          </button>
        )}
        <h1>选择伙伴</h1>
        <button onClick={controls} title="控制台" aria-label="控制台">
          <Ellipsis />
        </button>
        {preview && (
          <button title="隐藏窗口" aria-label="隐藏窗口" onClick={cancel}>
            <EyeOff />
          </button>
        )}
      </header>
      {error && (
        <div role="alert" className="problem">
          {error}
          <button
            onClick={() => {
              setError('');
              setRefresh((n) => n + 1);
            }}
          >
            <RefreshCw />
            重试
          </button>
        </div>
      )}
      {!partners && !error && <p role="status">{scope ? '正在寻找伙伴…' : '正在连接 Nimi…'}</p>}
      {partners && partners.length > 0 && (
        <div className="people">
          {partners.map((partner) => (
            <button
              className="person"
              key={partner.agentHandle}
              disabled={loading}
              onClick={() => void choose(partner)}
            >
              <Portrait partner={partner} />
              <span>{partner.displayName}</span>
              {selected?.agentHandle === partner.agentHandle ? <small>正在打开…</small> : <ChevronRight />}
            </button>
          ))}
        </div>
      )}
      {partners?.length === 0 && (
        <div className="empty">
          <p>还没有伙伴。先在 Nimi Home 添加一位，就能在这里见面。</p>
          <button className="primary" onClick={() => void partnersInHome()}>
            <CirclePlus />
            添加伙伴
          </button>
        </div>
      )}
      {preview && (
        <footer>
          <button disabled={loading} onClick={() => preview('file')}>
            <FileUp />
            预览文件
          </button>
          <button disabled={loading} onClick={() => preview('self')}>
            <Cat />
            看看奶糖
          </button>
        </footer>
      )}
    </section>
  );
}

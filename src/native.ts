import type { ControlAction, ControlSettings } from '../src-electron/control-actions.ts';
import type { Stage } from './stage.ts';

declare global {
  interface Window {
    avatarWindow: {
      control(
        action:
          | 'interactive'
          | 'pass'
          | 'hide'
          | 'hide-idle'
          | 'pin'
          | 'unpin'
          | 'larger'
          | 'smaller'
          | 'next-screen'
          | 'quit'
          | 'quit-ready',
      ): void;
      control(action: 'recall', hideRevision: number): void;
      control(action: 'grab' | 'drop', pointerId: number): void;
      control(action: 'move', pointerId: number, dx: number, dy: number): void;
      observePointer(
        listener: (cursor: { x: number; y: number } | undefined, sampledAt: number) => void,
      ): () => void;
      setControls(generation: string, state: ControlSettings): void;
      openControls(focus: boolean): void;
      observeControlAction(listener: (generation: string, action: ControlAction) => void): () => void;
      observeMenu(listener: (action: 'controls' | 'center' | 'quit') => void): () => void;
      observeScreenMove(listener: (available: boolean) => void): () => void;
      observe(
        listener: (visible: boolean, cursor: { x: number; y: number } | undefined, hideRevision: number) => void,
      ): () => void;
    };
  }
}

export function bindPointer(stage: () => Stage | undefined) {
  const native = window.avatarWindow;
  const panel = document.querySelector<HTMLElement>('#app')!;
  let hideTools: number | undefined;
  const revealTools = () => {
    window.clearTimeout(hideTools);
    panel.dataset.near = '';
    hideTools = window.setTimeout(() => {
      delete panel.dataset.near;
    }, 1800);
  };
  let dragging:
    | {
        pointerId: number;
        canvas: HTMLCanvasElement;
        x: number;
        y: number;
        last?: { dx: number; dy: number };
      }
    | undefined;
  let interactive = true;
  let visible = true;
  let hoverTimer: number | undefined;
  let lastPointerAt = 0;
  function change(next: boolean) {
    if (interactive === next) return;
    interactive = next;
    native.control(next ? 'interactive' : 'pass');
  }
  const stopHover = () => window.clearTimeout(hoverTimer);
  const probe = (x: number, y: number, moved = false) => {
    stopHover();
    if (!visible || dragging) return;
    const element = document.elementFromPoint(x, y);
    const current = stage();
    if (current && element === current.canvas) {
      const hit = current.hit(x, y);
      change(hit);
      if (moved && hit) revealTools();
    } else change(Boolean(element?.closest('[data-panel],nimi-shell')));
    // Both the silhouette and its floating controls can move out from
    // under a resting pointer. Only sample pixels while over the canvas.
    if (current) hoverTimer = window.setTimeout(() => probe(x, y), 100);
  };
  document.addEventListener('mouseleave', () => {
    lastPointerAt = Date.now();
    stopHover();
  });
  native.observePointer((cursor, sampledAt) => {
    if (!visible || dragging || sampledAt < lastPointerAt) return;
    lastPointerAt = sampledAt;
    stopHover();
    if (cursor) hoverTimer = window.setTimeout(() => probe(cursor.x, cursor.y), 0);
  });
  const body = (event: MouseEvent) => {
    const current = stage();
    return current && event.target === current.canvas && current.hit(event.clientX, event.clientY);
  };
  // Forwarded hover events still work on transparent pixels. Only the
  // captured pointer stream owns the gesture, never compatibility mouse events.
  window.addEventListener('mousemove', (event) => {
    lastPointerAt = Date.now();
    if (!dragging) probe(event.clientX, event.clientY, true);
  });
  window.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || dragging || !visible || event.button !== 0 || !body(event)) return;
    stopHover();
    change(true);
    const canvas = event.target as HTMLCanvasElement;
    canvas.setPointerCapture(event.pointerId);
    dragging = { pointerId: event.pointerId, canvas, x: event.screenX, y: event.screenY };
    native.control('grab', event.pointerId);
  });

  function drop() {
    if (!dragging) return;
    const { canvas, pointerId } = dragging;
    dragging = undefined;
    native.control('drop', pointerId);
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  }

  function sample(event: PointerEvent) {
    const current = dragging;
    if (!current || event.pointerId !== current.pointerId || !event.isTrusted) return;
    if (stage()?.canvas !== current.canvas) {
      drop();
      return;
    }
    // screenX/Y provide a stable DIP delta even after the window itself moves.
    const dx = Math.round(event.screenX - current.x),
      dy = Math.round(event.screenY - current.y);
    if (!current.last && Math.hypot(dx, dy) <= 4) return;
    if (current.last?.dx === dx && current.last.dy === dy) return;
    current.last = { dx, dy };
    native.control('move', current.pointerId, dx, dy);
  }
  window.addEventListener('pointermove', (event) => {
    if (event.buttons & 1) sample(event);
  });
  window.addEventListener('pointerup', (event) => {
    if (!event.isTrusted || dragging?.pointerId !== event.pointerId) return;
    // A fast drag may deliver no pressed move at all. Sample before releasing.
    sample(event);
    if (!dragging) return;
    const click = !dragging.last && event.button === 0 && body(event);
    drop();
    if (click) stage()?.onPress?.('tap');
    probe(event.clientX, event.clientY);
  });
  const cancel = (event: PointerEvent) => {
    if (dragging?.pointerId === event.pointerId) drop();
  };
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', drop);
  window.addEventListener('contextmenu', (event) => {
    if (!visible || dragging || !event.isTrusted || !body(event)) return;
    event.preventDefault();
    stage()?.onPress?.('controls');
  });
  native.observe((next, cursor) => {
    visible = next;
    lastPointerAt = Date.now();
    stopHover();
    delete panel.dataset.near;
    drop();
    change(true);
    if (visible && cursor) hoverTimer = window.setTimeout(() => probe(cursor.x, cursor.y), 0);
  });
}

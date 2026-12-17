import { findCenterEdge } from './center-layout.ts';
import type { Stage } from './stage.ts';

declare global {
  interface Window {
    avatarWindow: {
      control(
        action:
          | 'interactive'
          | 'pass'
          | 'hide'
          | 'recall'
          | 'pin'
          | 'unpin'
          | 'larger'
          | 'smaller'
          | 'next-screen'
          | 'quit',
      ): void;
      control(action: 'grab' | 'drop', pointerId: number): void;
      control(action: 'move', pointerId: number, dx: number, dy: number): void;
      observePointer(
        listener: (cursor: { x: number; y: number } | undefined, sampledAt: number) => void,
      ): () => void;
      observeScreenMove(listener: (available: boolean) => void): () => void;
      observe(listener: (visible: boolean, cursor?: { x: number; y: number }) => void): () => void;
    };
  }
}

export function bindPointer(stage: () => Stage | undefined) {
  const native = window.avatarWindow;
  const shell = document.querySelector('nimi-shell')!;
  const panel = document.querySelector<HTMLElement>('#app')!;
  let movingCenter = false;
  let settled: number | undefined;

  // Hit testing returns the public shell host even when the target is
  // inside it. The shell owns the icon, its position and its drag gesture.
  const layout = () =>
    requestAnimationFrame(() => {
      const edge = findCenterEdge(
        window.innerWidth,
        window.innerHeight,
        (x, y) => document.elementFromPoint(x, y) === shell,
      );
      if (edge) panel.dataset.center = edge;
    });
  layout();
  shell.addEventListener('nimi:ready', layout);
  shell.addEventListener('nimi:scope-change', layout);
  window.addEventListener('resize', layout);
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (dragging) return;
      movingCenter = event.target === shell;
      if (movingCenter) {
        window.clearTimeout(settled);
        change(true);
      }
    },
    true,
  );
  const centerDrop = () => {
    if (!movingCenter) return;
    movingCenter = false;
    layout();
    // The shell snaps to the edge over 240ms. A release near the middle
    // may leave both hit-test lines empty on the first frame.
    settled = window.setTimeout(layout, 300);
  };
  window.addEventListener('pointerup', centerDrop, true);
  window.addEventListener('pointercancel', centerDrop, true);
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
  const probe = (x: number, y: number) => {
    stopHover();
    if (!visible || movingCenter || dragging) return;
    const element = document.elementFromPoint(x, y);
    const current = stage();
    if (current && element === current.canvas) {
      change(current.hit(x, y));
      // A sleeve can move across a resting cursor. Sample only this pixel,
      // only while it is over the canvas and no drag is in progress.
      hoverTimer = window.setTimeout(() => probe(x, y), 100);
    } else change(Boolean(element?.closest('[data-panel],nimi-shell')));
  };
  document.addEventListener('mouseleave', () => {
    lastPointerAt = Date.now();
    stopHover();
  });
  native.observePointer((cursor, sampledAt) => {
    if (!visible || movingCenter || dragging || sampledAt < lastPointerAt) return;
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
    if (!dragging) probe(event.clientX, event.clientY);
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
    if (click) stage()?.actor.play();
    probe(event.clientX, event.clientY);
  });
  const cancel = (event: PointerEvent) => {
    if (dragging?.pointerId === event.pointerId) drop();
  };
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', drop);
  window.addEventListener('blur', centerDrop);
  native.observe((next, cursor) => {
    visible = next;
    lastPointerAt = Date.now();
    stopHover();
    centerDrop();
    drop();
    change(true);
    if (visible && cursor) hoverTimer = window.setTimeout(() => probe(cursor.x, cursor.y), 0);
  });
}

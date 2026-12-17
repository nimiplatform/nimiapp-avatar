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
          | 'grab'
          | 'move'
          | 'drop'
          | 'pin'
          | 'unpin'
          | 'larger'
          | 'smaller'
          | 'next-screen'
          | 'quit',
      ): void;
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
  let dragging = false,
    moved = false,
    startX = 0,
    startY = 0;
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
  window.addEventListener('mousemove', (event) => {
    lastPointerAt = Date.now();
    if (movingCenter) return;
    if (dragging) {
      if (!event.buttons) {
        drop();
        probe(event.clientX, event.clientY);
        return;
      }
      if (!moved) moved = Math.hypot(event.screenX - startX, event.screenY - startY) > 4;
      if (moved) native.control('move');
      return;
    }
    probe(event.clientX, event.clientY);
  });
  window.addEventListener('pointerdown', (event) => {
    if (!visible || event.button !== 0 || !body(event)) return;
    stopHover();
    change(true);
    (event.target as HTMLCanvasElement).setPointerCapture(event.pointerId);
    startX = event.screenX;
    startY = event.screenY;
    moved = false;
    dragging = true;
    native.control('grab');
  });

  function drop() {
    if (!dragging) return;
    dragging = false;
    native.control('drop');
  }

  window.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    drop();
    if (!moved && body(event)) stage()?.actor.play();
    probe(event.clientX, event.clientY);
  });
  window.addEventListener('pointercancel', drop);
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

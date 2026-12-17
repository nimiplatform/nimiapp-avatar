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
          | 'quit',
      ): void;
      observe(listener: (visible: boolean) => void): () => void;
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
  function change(next: boolean) {
    if (interactive === next) return;
    interactive = next;
    native.control(next ? 'interactive' : 'pass');
  }
  const body = (event: MouseEvent) =>
    event.target instanceof HTMLCanvasElement && stage()?.hit(event.clientX, event.clientY);
  window.addEventListener('mousemove', (event) => {
    if (movingCenter) return;
    if (dragging) {
      if (!event.buttons) {
        drop();
        return;
      }
      if (!moved) moved = Math.hypot(event.screenX - startX, event.screenY - startY) > 4;
      if (moved) native.control('move');
      return;
    }
    const element = document.elementFromPoint(event.clientX, event.clientY);
    change(Boolean(element?.closest('[data-panel],nimi-shell') || body(event)));
  });
  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !body(event)) return;
    (event.target as HTMLCanvasElement).setPointerCapture(event.pointerId);
    startX = event.screenX;
    startY = event.screenY;
    moved = false;
    dragging = true;
    native.control('grab');
  });

  function drop() {
    dragging = false;
    native.control('drop');
  }

  window.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    drop();
    if (!moved && body(event)) stage()?.actor.play();
  });
  window.addEventListener('pointercancel', drop);
  window.addEventListener('blur', drop);
  window.addEventListener('blur', centerDrop);
  native.observe(() => {
    drop();
    change(true);
  });
}

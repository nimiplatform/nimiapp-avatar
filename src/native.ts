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
  native.observe(() => {
    drop();
    change(true);
  });
}

type Rect = { x: number; y: number; width: number; height: number };

export function companionBounds(rect: Rect, area: Rect, scale: number): Rect {
  const width = Math.min(area.width, Math.round(410 * scale));
  const height = Math.min(area.height, Math.round(680 * scale));
  const x = Math.round(rect.x + (rect.width - width) / 2);
  const y = rect.y + rect.height - height;
  return {
    x: Math.max(area.x, Math.min(area.x + area.width - width, x)),
    y: Math.max(area.y, Math.min(area.y + area.height - height, y)),
    width,
    height,
  };
}

const windowScales = [0.8, 0.85, 1, 1.15, 1.3, 1.45, 1.5] as const;
export type WindowScale = (typeof windowScales)[number];

export function adjacentScale(current: WindowScale, direction: 'smaller' | 'larger'): WindowScale {
  const index = windowScales.indexOf(current);
  return windowScales[index + (direction === 'larger' ? 1 : -1)] ?? current;
}

// Preserve the fraction of available window travel in DIP. A window filling
// one axis has no preferred position on that axis, so center it on arrival.
export function moveBetweenWorkAreas(rect: Rect, from: Rect, to: Rect, scale: WindowScale): Rect {
  const { width, height } = companionBounds(rect, to, scale);
  const fraction = (offset: number, travel: number) =>
    travel > 0 ? Math.max(0, Math.min(1, offset / travel)) : 0.5;
  return {
    x: to.x + Math.round(fraction(rect.x - from.x, from.width - rect.width) * (to.width - width)),
    y: to.y + Math.round(fraction(rect.y - from.y, from.height - rect.height) * (to.height - height)),
    width,
    height,
  };
}

// Work areas and both windows are in DIP. Prefer the right unless the left
// fits better, then clamp for a narrow display or a reserved system bar.
export function controlBounds(panel: Rect, area: Rect, height: number): Rect {
  const width = Math.min(306, area.width);
  const gap = 8;
  const left = panel.x - area.x;
  const right = area.x + area.width - panel.x - panel.width;
  const desired =
    right >= width + gap || right >= left ? panel.x + panel.width + gap : panel.x - width - gap;
  const h = Math.min(height, area.height);
  return {
    x: Math.max(area.x, Math.min(desired, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(Math.round(panel.y + (panel.height - h) / 2), area.y + area.height - h)),
    width,
    height: h,
  };
}

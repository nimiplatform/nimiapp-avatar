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

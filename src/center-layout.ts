// The 46px handle is inset 16px on either edge at all supported panel
// sizes. One sample per 32px along its centerline reaches the round target.
// A modal covering both edges gives no evidence of a change in docking.
export function findCenterEdge(
  width: number,
  height: number,
  hit: (x: number, y: number) => boolean,
): 'left' | 'right' | undefined {
  const center = 16 + 46 / 2;
  for (let y = 16; y < height; y += 32) {
    const left = hit(center, y);
    const right = hit(width - center, y);
    if (left !== right) return left ? 'left' : 'right';
  }
}

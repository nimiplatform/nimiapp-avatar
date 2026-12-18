// Only these bits are projected to the isolated tool window. An instance
// identifier stays between the host and the renderer owning the display.
export const settings = [
  'active',
  'display',
  'pinned',
  'portrait',
  'multiScreen',
  'muted',
  'quiet',
  'motion',
  'busy',
  'call',
  'limitedMouth',
  'disconnected',
] as const;
export type ControlSettings = Record<(typeof settings)[number], boolean>;

export const commands = [
  'close',
  'switch',
  'larger',
  'smaller',
  'pin',
  'portrait',
  'quiet',
  'mute',
  'motion',
  'next-screen',
  'center',
  'refresh',
  'stop',
  'hide',
  'quit',
] as const;
export type ControlAction = (typeof commands)[number];

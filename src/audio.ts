import type { NimiAgentRealtimePlaybackPort } from '@nimiplatform/kit/features/agent-realtime/headless';

type Track = {
  next: number;
  completed: boolean;
  sources: Set<AudioBufferSourceNode>;
  drained: Promise<void>;
  finish: () => void;
};

export class VoiceOutput {
  #context?: AudioContext;
  #meter?: AnalyserNode;
  #samples = new Float32Array(512);
  #tracks = new Map<string, Track>();
  #epoch = 0;
  #manual = false;
  #streaming = false;
  #source?: AudioBufferSourceNode;
  #started = 0;

  get progress() {
    if (!this.#source?.buffer || !this.#context) return null;
    const elapsed = this.#context.getOutputTimestamp().contextTime;
    if (elapsed === undefined) return null;
    return Math.max(0, Math.min(1, (elapsed - this.#started) / this.#source.buffer.duration));
  }
  #changed: (playing: boolean) => void;

  constructor(changed: (playing: boolean) => void) {
    this.#changed = changed;
  }

  get manual() {
    return this.#manual;
  }

  mouth = () => {
    if (!this.#meter || this.#context?.state !== 'running') return undefined;
    if (!this.#source && !this.#streaming) {
      // An underrun between two PCM frames is silence, not a finished utterance.
      for (const track of this.#tracks.values()) if (track.next > 0) return 0;
      return undefined;
    }
    this.#meter.getFloatTimeDomainData(this.#samples);
    let energy = 0;
    for (const sample of this.#samples) energy += sample * sample;
    return Math.min(1, Math.max(0, Math.sqrt(energy / this.#samples.length) - 0.006) * 6);
  };

  #device() {
    if (!this.#context) {
      this.#context = new AudioContext({ latencyHint: 'interactive' });
    }
    if (!this.#meter) {
      this.#meter = this.#context.createAnalyser();
      this.#meter.fftSize = this.#samples.length;
      this.#meter.connect(this.#context.destination);
    }
    return this.#context;
  }

  async play(manual: boolean, read: () => Promise<Uint8Array>, valid: () => Promise<boolean>) {
    if (this.#manual && !manual) return;
    this.stop();
    this.#manual = manual;
    const epoch = this.#epoch;
    const context = this.#device();
    this.#changed(true);
    try {
      if (context.state !== 'running') {
        if (!manual) throw new Error('设备暂停了播放，请点击「朗读」');
        await context.resume();
      }
      if (epoch !== this.#epoch) return;
      const data = await read();
      if (epoch !== this.#epoch) return;
      const buffer = await context.decodeAudioData(new Uint8Array(data).buffer);
      if (
        epoch !== this.#epoch ||
        !(await valid()) ||
        epoch !== this.#epoch ||
        context.state !== 'running'
      ) {
        if (epoch === this.#epoch) this.stop();
        return;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.#meter!);
      this.#source = source;
      source.onended = () => {
        if (this.#source === source) this.stop();
      };
      this.#started = context.currentTime;
      source.start(this.#started);
    } catch (error) {
      if (epoch !== this.#epoch) return;
      this.stop();
      throw error;
    }
  }

  stop() {
    this.#epoch++;
    this.#manual = false;
    const current = this.#source;
    this.#source = undefined;
    if (current) {
      current.onended = null;
      current.stop();
      current.disconnect();
    }
    this.#streaming = false;
    for (const key of this.#tracks.keys()) this.#stopTrack(key);
    this.#releaseMeter();
    this.#changed(false);
  }

  #releaseMeter() {
    this.#meter?.disconnect();
    this.#meter = undefined;
  }

  #syncPlayback() {
    const streaming = [...this.#tracks.values()].some((track) => track.sources.size > 0);
    if (this.#streaming === streaming) return;
    this.#streaming = streaming;
    this.#changed(streaming);
  }

  #stopTrack(id: string) {
    const track = this.#tracks.get(id);
    if (!track) return;
    this.#tracks.delete(id);
    for (const source of track.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    track.finish();
    if (!this.#tracks.size && !this.#source) this.#releaseMeter();
    if (this.#streaming) this.#syncPlayback();
  }

  // The same meter samples what is actually connected to this device for
  // standalone speech and the negotiated PCM stream of the current call.
  realtime(): NimiAgentRealtimePlaybackPort {
    let closed = false;
    const epoch = this.#epoch;
    const valid = () => !closed && epoch === this.#epoch;
    return {
      writeAudioFrame: async ({ outputTrackId, frame, format }) => {
        if (!valid()) return;
        const context = this.#device();

        const count = frame.byteLength / (2 * format.channelCount);
        if (!Number.isInteger(count) || count <= 0 || frame.byteLength > format.maximumFrameBytes) {
          throw new Error('通话音频帧长度不正确');
        }
        const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        const buffer = context.createBuffer(format.channelCount, count, format.sampleRateHz);
        for (let i = 0; i < format.channelCount; i++) {
          const channel = buffer.getChannelData(i);
          for (let k = 0; k < count; k++)
            channel[k] = view.getInt16((k * format.channelCount + i) * 2, true) / 32768;
        }
        let track = this.#tracks.get(outputTrackId);
        if (!track) {
          const { promise, resolve } = Promise.withResolvers<void>();
          track = { next: 0, completed: false, sources: new Set(), drained: promise, finish: resolve };
          this.#tracks.set(outputTrackId, track);
        }
        // Interrupt may arrive while a suspended device resumes. The write
        // belongs to this exact track and must never recreate it afterwards.
        if (context.state !== 'running') {
          try {
            await context.resume();
          } catch (error) {
            if (!valid() || this.#tracks.get(outputTrackId) !== track) return;
            throw error;
          }
          if (!valid() || this.#tracks.get(outputTrackId) !== track) return;
          if (this.#context?.state !== 'running') throw new Error('无法恢复通话播放');
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.#meter!);
        track.sources.add(source);
        source.onended = () => {
          source.disconnect();
          track.sources.delete(source);
          if (track.sources.size === 0 && this.#tracks.get(outputTrackId) === track) {
            if (track.completed) this.#stopTrack(outputTrackId);
            else this.#syncPlayback();
          }
        };
        const start = Math.max(context.currentTime, track.next);
        source.start(start);
        track.next = start + buffer.duration;
        this.#syncPlayback();
      },
      finishOutputTrack: async ({ outputTrackId, lifecycle }) => {
        if (!valid()) return;
        const track = this.#tracks.get(outputTrackId);
        if (!track) return;
        if (lifecycle === 'completed' && track.sources.size) {
          track.completed = true;
          await track.drained;
        } else this.#stopTrack(outputTrackId);
      },
      interruptOutputTrack: async ({ outputTrackId }) => {
        if (valid()) this.#stopTrack(outputTrackId);
      },
      close: async () => {
        if (valid()) this.stop();
        closed = true;
      },
    };
  }

  dispose() {
    this.stop();
    void this.#context?.close();
  }
}

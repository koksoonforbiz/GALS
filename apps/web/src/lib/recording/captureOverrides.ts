/**
 * Capture overrides for the collaborative project workspace
 * (docs/collab/INTEGRATION_POINTS.md I9). Only the collab workspace sets
 * them, from its course settings, and clears them when it closes. Everywhere
 * else they are empty, so the webcam and replay recorders keep their own
 * constants: 800 kbit/s webcam, a snapshot every second (3 s gentle).
 */
export interface CaptureOverrides {
  /** Webcam bitrate for new recordings (bits per second). */
  webcamBitsPerSecond?: number;
  /** Lean replay: periodic snapshots this far apart, plus one on each requested switch. */
  snapshotIntervalMs?: number;
  /** Elements whose pixels are masked in replay snapshots (rebuilt from another record). */
  maskSelector?: string;
}

let current: CaptureOverrides = {};

export function getCaptureOverrides(): CaptureOverrides {
  return current;
}

export function setCaptureOverrides(o: CaptureOverrides): void {
  current = { ...o };
}

export function clearCaptureOverrides(): void {
  current = {};
}

/** The webcam bitrate to use: the override, else the recorder's own default. */
export function webcamBitsPerSecond(defaultBps: number): number {
  const v = current.webcamBitsPerSecond;
  return typeof v === 'number' && v > 0 ? v : defaultBps;
}

/** Event a page dispatches to ask for one replay snapshot now (lean mode only). */
export const REPLAY_SNAPSHOT_EVENT = 'gals:replay-snapshot';

/** Asks the replay recorder for one snapshot (for example a panel switch). No-op unless lean. */
export function requestReplaySnapshot(trigger: string): void {
  if (!current.snapshotIntervalMs || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(REPLAY_SNAPSHOT_EVENT, { detail: trigger }));
}

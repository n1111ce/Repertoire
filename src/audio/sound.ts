import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';

let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  freq: number,
  endFreq: number,
  duration: number,
  volume: number,
  type: OscillatorType = 'triangle'
): void {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration);
}

export type SoundKind = 'move' | 'capture' | 'check' | 'correct' | 'wrong';

export function playSound(kind: SoundKind, enabled: boolean): void {
  if (!enabled) return;
  try {
    switch (kind) {
      case 'move':
        // Crisp wooden tap like Lichess standard sound
        playTone(260, 110, 0.065, 0.18, 'triangle');
        break;
      case 'capture':
        playTone(340, 95, 0.09, 0.24, 'sawtooth');
        break;
      case 'check':
        playTone(540, 320, 0.11, 0.18, 'triangle');
        break;
      case 'correct':
        playTone(520, 780, 0.09, 0.14, 'sine');
        break;
      case 'wrong':
        playTone(170, 115, 0.14, 0.2, 'sawtooth');
        break;
    }
  } catch {
    // Audio playback may be blocked before first gesture
  }
}

export function triggerHaptic(
  kind: 'light' | 'success' | 'error',
  enabled: boolean
): void {
  if (!enabled) return;
  try {
    if (kind === 'light') {
      Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
    } else if (kind === 'success') {
      Haptics.notification({ type: NotificationType.Success }).catch(() => {});
    } else {
      Haptics.notification({ type: NotificationType.Error }).catch(() => {});
    }
  } catch {
    // Ignore on web browsers without Capacitor bridge
  }
}

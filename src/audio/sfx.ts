/** Áudio sintetizado via WebAudio — sem assets externos; volume e mudo. */
export class Sfx {
  private ctx: AudioContext | null = null;
  muted = false;
  volume = 0.5;

  private ensure(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      try {
        const AC = window.AudioContext ?? (window as any).webkitAudioContext;
        this.ctx = new AC();
      } catch { return null; }
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  private tone(freq: number, durationMs: number, type: OscillatorType = "sine", gainScale = 1, delayMs = 0) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delayMs / 1000;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.3 * this.volume * gainScale, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationMs / 1000);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + durationMs / 1000 + 0.05);
  }

  click() { this.tone(660, 60, "triangle", 0.6); }
  correct() { this.tone(523, 120, "sine"); this.tone(784, 200, "sine", 1, 110); }
  wrong() { this.tone(196, 260, "sawtooth", 0.5); }
  timeout() { this.tone(147, 400, "square", 0.35); }
  countdownBeep() { this.tone(880, 90, "square", 0.5); }
  victory() {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 220, "sine", 1, i * 140));
  }
}

export const sfx = new Sfx();

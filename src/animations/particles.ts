/** Partículas 2D em canvas — qualidade Ultra/Normal/Desempenho. */
export type Quality = "ultra" | "normal" | "performance";

interface Particle {
  x: number; y: number; vx: number; vy: number;
  life: number; maxLife: number; size: number; color: string;
}

export class ParticleSystem {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private particles: Particle[] = [];
  private raf = 0;
  private running = false;
  quality: Quality = "ultra";
  enabled = true;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.resize();
    window.addEventListener("resize", () => this.resize());
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) this.enabled = false;
  }

  private resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  private cap(): number {
    if (!this.enabled) return 0;
    if (this.quality === "ultra") return 220;
    if (this.quality === "normal") return 90;
    return 25;
  }

  burst(x: number, y: number, color: string, count = 40) {
    const cap = this.cap();
    if (cap === 0) return;
    const n = Math.min(count, this.quality === "performance" ? 10 : count);
    for (let i = 0; i < n && this.particles.length < cap; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 1 + Math.random() * 4;
      this.particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1.5,
        life: 0, maxLife: 50 + Math.random() * 40,
        size: 2 + Math.random() * 3, color
      });
    }
    this.start();
  }

  /** Chuva de confetes para a vitória final. */
  confetti() {
    const colors = ["#ffd166", "#6c5ce7", "#00d2ff", "#2ecc71", "#ff5e57"];
    const w = this.canvas.width;
    const n = this.quality === "performance" ? 15 : this.quality === "normal" ? 40 : 90;
    for (let i = 0; i < n; i++) {
      this.particles.push({
        x: Math.random() * w, y: -10,
        vx: (Math.random() - 0.5) * 2, vy: 1.5 + Math.random() * 3,
        life: 0, maxLife: 160 + Math.random() * 80,
        size: 3 + Math.random() * 4,
        color: colors[Math.floor(Math.random() * colors.length)]
      });
    }
    this.start();
  }

  ambient(count = 30) {
    const w = this.canvas.width, h = this.canvas.height;
    const n = Math.min(count, this.cap());
    for (let i = 0; i < n; i++) {
      this.particles.push({
        x: Math.random() * w, y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.3, vy: -0.15 - Math.random() * 0.3,
        life: 0, maxLife: 400 + Math.random() * 300,
        size: 1 + Math.random() * 2, color: "rgba(150,132,205,0.45)"
      });
    }
    this.start();
  }

  private start() {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.particles = this.particles.filter((p) => p.life < p.maxLife && p.y < this.canvas.height + 20);
      for (const p of this.particles) {
        p.life++; p.x += p.vx; p.y += p.vy; p.vy += 0.03;
        const alpha = 1 - p.life / p.maxLife;
        this.ctx.globalAlpha = Math.max(0, alpha);
        this.ctx.fillStyle = p.color;
        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        this.ctx.fill();
      }
      this.ctx.globalAlpha = 1;
      if (this.particles.length > 0 || this.ambientWanted) {
        this.raf = requestAnimationFrame(tick);
      } else {
        this.running = false;
        cancelAnimationFrame(this.raf);
      }
    };
    this.raf = requestAnimationFrame(tick);
  }

  private ambientWanted = false;
  startAmbient() {
    if (!this.enabled || this.ambientWanted) return;
    this.ambientWanted = true;
    this.ambient(40);
  }
  stop() { this.particles = []; this.ambientWanted = false; cancelAnimationFrame(this.raf); this.running = false; }
}

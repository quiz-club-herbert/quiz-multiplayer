/**
 * Cronômetro LOCAL por jogador — regra central da competição (seção 1.1):
 * o limite de tempo conta a partir do instante em que a pergunta fica visível/interativa
 * até a seleção, usando performance.now() no próprio dispositivo.
 * O armazenamento remoto nunca é cronômetro nem árbitro por ordem de chegada.
 */

export interface TimerClock {
  now(): number;
}

export const systemClock: TimerClock = { now: () => performance.now() };

export type TimerState = "idle" | "running" | "stopped";

export class TimerEngine {
  private state: TimerState = "idle";
  private startedAt = 0;
  private timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  private onTimeout: (() => void) | null = null;
  private pausedForVisibility = false;

  constructor(private clock: TimerClock = systemClock, private limitMs: number = 15000) {}

  get currentState(): TimerState { return this.state; }

  setLimit(ms: number) { this.limitMs = ms; }

  /** Chamado SOMENTE quando pergunta+alternativas estão visíveis e interativas. */
  start(onTimeout?: () => void, initialElapsedMs = 0) {
    if (this.state === "running") return;
    this.state = "running";
    this.pausedForVisibility = false;
    const elapsed = Number.isFinite(initialElapsedMs) ? Math.max(0, initialElapsedMs) : 0;
    this.startedAt = this.clock.now() - elapsed;
    this.onTimeout = onTimeout ?? null;
    if (this.limitMs > 0) {
      this.timeoutHandle = setTimeout(() => this.onTimeout?.(), Math.max(0, this.limitMs - elapsed));
    }
  }

  /** Tempo decorrido em ms, inteiro (não arredondado para cima). */
  elapsedMs(): number {
    if (this.state !== "running") return 0;
    return Math.max(0, Math.floor(this.clock.now() - this.startedAt));
  }

  remainingMs(): number { return Math.max(0, this.limitMs - this.elapsedMs()); }

  /** Aba oculta durante a tentativa: invalida a questão em curso (regra do plano). */
  markHidden() {
    if (this.state === "running") this.pausedForVisibility = true;
  }

  wasHiddenDuringAttempt(): boolean { return this.pausedForVisibility; }

  /** Interrompe sem vencer; retorna tempo decorrido se perguntado. */
  stop(): number {
    if (this.timeoutHandle) { clearTimeout(this.timeoutHandle); this.timeoutHandle = null; }
    const ms = this.elapsedMs();
    this.state = "stopped";
    return ms;
  }

  reset() {
    if (this.timeoutHandle) { clearTimeout(this.timeoutHandle); this.timeoutHandle = null; }
    this.state = "idle";
    this.startedAt = 0;
    this.pausedForVisibility = false;
  }

  isInTime(elapsed: number): boolean { return elapsed <= this.limitMs; }
}

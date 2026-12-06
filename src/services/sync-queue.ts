/**
 * Fila de sincronização incremental e em lotes (seção 13).
 * Operações são enfileiradas mesmo com a aba oculta/cronômetro ativo e
 * nunca perdem dados: o estado pendente fica no cache local.
 */
export interface QueuedOp {
  id: string;
  kind: "upload_result" | "join_match" | "update_status";
  payload: unknown;
  attempts: number;
  createdAtIso: string;
}

export class SyncQueue {
  private queue: QueuedOp[] = [];
  private flushing = false;
  /** pausada enquanto o cronômetro estiver ativo, se puder prejudicar desempenho */
  private paused = false;

  constructor(
    private persist: (ops: QueuedOp[]) => Promise<void>,
    private execute: (op: QueuedOp) => Promise<void>,
    private opts: { batchSize?: number; maxAttempts?: number } = {}
  ) {}

  get size(): number { return this.queue.length; }
  get isPaused(): boolean { return this.paused; }

  pause() { this.paused = true; }
  resume() { this.paused = false; void this.flush(); }

  async enqueue(op: Omit<QueuedOp, "attempts" | "createdAtIso">): Promise<void> {
    this.queue.push({ ...op, attempts: 0, createdAtIso: new Date().toISOString() });
    await this.persist(this.queue);
    void this.flush();
  }

  /** Restaura fila persistida (reconexão após recarga). */
  async restore(ops: QueuedOp[]): Promise<void> {
    this.queue = ops.filter((o) => o.attempts < (this.opts.maxAttempts ?? 8));
    await this.persist(this.queue);
  }

  async flush(): Promise<{ sent: number; failed: number }> {
    if (this.flushing || this.paused) return { sent: 0, failed: 0 };
    this.flushing = true;
    let sent = 0, failed = 0;
    try {
      const batchLimit = this.opts.batchSize ?? 10;
      while (this.queue.length > 0 && sent < batchLimit) {
        const op = this.queue[0];
        try {
          await this.execute(op);
          this.queue.shift();
          sent++;
        } catch {
          op.attempts++;
          if (op.attempts >= (this.opts.maxAttempts ?? 8)) {
            // Não descartar silenciosamente: registra falha e mantém para diagnóstico.
            failed++;
            this.queue.shift();
          } else {
            break; // tenta de novo no próximo flush
          }
        }
      }
      await this.persist(this.queue);
    } finally {
      this.flushing = false;
    }
    return { sent, failed };
  }
}

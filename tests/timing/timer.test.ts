import { describe, it, expect, vi } from "vitest";
import { TimerEngine, type TimerClock } from "../../src/core/timer-engine.js";

function fakeClock(start = 0): TimerClock & { advance(ms: number): number } {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("timer-engine (cronômetro local por dispositivo)", () => {
  it("medição começa no start() e termina na seleção (elapsed)", () => {
    const clock = fakeClock(1000);
    const timer = new TimerEngine(clock, 15000);
    expect(timer.elapsedMs()).toBe(0);
    timer.start();
    clock.advance(1240);
    expect(timer.elapsedMs()).toBe(1240);
    const elapsed = timer.stop();
    expect(elapsed).toBe(1240);
    expect(timer.currentState).toBe("stopped");
  });

  it("tempo decorrido é inteiro (não arredondado)", () => {
    const clock = fakeClock(0);
    const timer = new TimerEngine(clock, 15000);
    timer.start();
    clock.advance(1239.7);
    expect(timer.elapsedMs()).toBe(1239);
  });

  it("aceita o atraso estimado entre a confirmação da sala e o início do cronômetro visível", () => {
    const clock = fakeClock(5000);
    const timer = new TimerEngine(clock, 15000);
    timer.start(undefined, 180);
    expect(timer.elapsedMs()).toBe(180);
    clock.advance(320);
    expect(timer.elapsedMs()).toBe(500);
  });

  it("dispara onTimeout quando o limite é atingido", async () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const timer = new TimerEngine(systemClockMock(0), 7000);
    timer.start(onTimeout);
    vi.advanceTimersByTime(7001);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("isInTime usa comparação não arredondada com o limite", () => {
    const timer = new TimerEngine(fakeClock(), 10000);
    expect(timer.isInTime(10000)).toBe(true);
    expect(timer.isInTime(10000.5)).toBe(false);
  });

  it("markHidden registra que a aba ficou oculta durante a tentativa", () => {
    const timer = new TimerEngine(fakeClock(), 15000);
    timer.start();
    timer.markHidden();
    expect(timer.wasHiddenDuringAttempt()).toBe(true);
    timer.reset();
    expect(timer.wasHiddenDuringAttempt()).toBe(false);
  });
});

function systemClockMock(start: number): TimerClock {
  let t = start;
  return { now: () => t };
}

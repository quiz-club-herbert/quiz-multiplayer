// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionIndicator, countdownUntil } from "../../src/components/ui.js";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("controles sociais da partida", () => {
  it("mostra desconexão e tenta recuperar ao voltar a rede", () => {
    const reconnect = vi.fn();
    const status = connectionIndicator(reconnect);
    document.body.append(status.element);

    window.dispatchEvent(new Event("offline"));
    expect(status.element.textContent).toContain("Sem conexão");
    window.dispatchEvent(new Event("online"));
    expect(status.element.textContent).toContain("Reconectando");
    expect(reconnect).toHaveBeenCalledOnce();
    status.markConnected();
    expect(status.element.textContent).toContain("Conectado");
    status.destroy();
  });

  it("segue o mesmo instante de início e toca três sinais", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const done = vi.fn();
    const beep = vi.fn();
    const stop = countdownUntil("2026-12-06T12:00:03.000Z", done, beep);

    expect(document.querySelector(".countdown .num")?.textContent).toBe("3");
    vi.advanceTimersByTime(1000);
    expect(document.querySelector(".countdown .num")?.textContent).toBe("2");
    vi.advanceTimersByTime(1000);
    expect(document.querySelector(".countdown .num")?.textContent).toBe("1");
    vi.advanceTimersByTime(1000);
    expect(done).toHaveBeenCalledOnce();
    expect(beep).toHaveBeenCalledTimes(3);
    expect(document.querySelector(".countdown")).toBeNull();
    stop();
  });
});

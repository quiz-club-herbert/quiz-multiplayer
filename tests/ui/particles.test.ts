import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParticleSystem } from "../../src/animations/particles.js";

beforeEach(() => {
  vi.stubGlobal("window", {
    innerWidth: 400,
    innerHeight: 800,
    addEventListener: vi.fn(),
    matchMedia: () => ({ matches: false })
  });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => vi.unstubAllGlobals());

describe("partículas ambientais", () => {
  it("não duplica a camada quando o arranque é chamado mais de uma vez", () => {
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      globalAlpha: 1,
      fillStyle: ""
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context
    } as unknown as HTMLCanvasElement;
    const particles = new ParticleSystem(canvas);

    particles.startAmbient();
    particles.startAmbient();

    expect((particles as any).particles).toHaveLength(40);
  });
});

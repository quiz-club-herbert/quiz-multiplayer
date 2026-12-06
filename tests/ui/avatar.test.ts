import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { AVATARS, avatarImage } from "../../src/components/ui.js";

let dom: JSDOM;

beforeEach(() => {
  dom = new JSDOM("");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: dom.window.document
  });
});

afterEach(() => dom.window.close());

describe("avatares do elenco", () => {
  it("expõe IDs estáveis e gera a imagem com texto alternativo", () => {
    expect(AVATARS.map((avatar) => avatar.id)).toContain("lume");

    const image = avatarImage("lume", "avatar-option-image");
    expect(image.tagName).toBe("IMG");
    expect(image.getAttribute("src")).toBe("./avatars/lume.webp");
    expect(image.getAttribute("alt")).toBe("Avatar Lume");
    expect(image.className).toBe("avatar-option-image");
  });

  it("mantém o avatar equivalente para perfis antigos", () => {
    const image = avatarImage("🦁", "avatar-portrait");
    expect(image.getAttribute("src")).toBe("./avatars/brasa.webp");
    expect(image.getAttribute("alt")).toBe("Avatar Brasa");
  });

  it("usa Lume como retrato padrão para IDs desconhecidos", () => {
    const image = avatarImage("avatar-que-nao-existe", "avatar-portrait");
    expect(image.getAttribute("src")).toBe("./avatars/lume.webp");
    expect(image.getAttribute("alt")).toBe("Avatar Lume");
  });
});

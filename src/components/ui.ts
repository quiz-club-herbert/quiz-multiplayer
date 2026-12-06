/** Helpers de DOM compartilhados entre telas. */

type AttrValue = string | number | boolean | null | undefined | ((ev: Event) => void);

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, AttrValue> = {}, children: (Node | string | null | undefined)[] = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c == null) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

export function clear(node: Element) { node.replaceChildren(); }

export function toast(message: string, ms = 3200) {
  document.querySelectorAll(".toast").forEach((t) => t.remove());
  const t = el("div", { class: "toast" }, [message]);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

export function countdownOverlay(onDone: () => void, seconds = 3): () => void {
  const overlay = el("div", { class: "countdown" });
  const num = el("div", { class: "num" }, [String(seconds)]);
  overlay.append(num);
  document.body.append(overlay);
  let remaining = seconds;
  const beep = () => {
    try { (window as any).__sfx?.countdownBeep?.(); } catch { /* sem áudio */ }
  };
  beep();
  const interval = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearInterval(interval);
      overlay.remove();
      onDone();
    } else {
      num.textContent = String(remaining);
      num.style.animation = "none";
      void num.offsetWidth; // reinicia animação
      num.style.animation = "";
      beep();
    }
  }, 900);
  return () => { clearInterval(interval); overlay.remove(); };
}

export const AVATARS = [
  { id: "lume", name: "Lume" },
  { id: "pipoca", name: "Pipoca" },
  { id: "kiwi", name: "Kiwi" },
  { id: "brasa", name: "Brasa" },
  { id: "nori", name: "Nori" },
  { id: "sol", name: "Sol" },
  { id: "astro", name: "Astro" },
  { id: "figo", name: "Figo" },
  { id: "amora", name: "Amora" },
  { id: "byte", name: "Byte" }
] as const;

const AVATAR_BY_ID = new Map<string, typeof AVATARS[number]>(AVATARS.map((avatar) => [avatar.id, avatar]));

const LEGACY_AVATARS: Record<string, string> = {
  "🦁": "brasa", "🐉": "nori", "🦊": "brasa", "🐼": "figo",
  "🦉": "astro", "🐺": "nori", "🦅": "astro", "🐢": "kiwi",
  "🦄": "lume", "🐙": "pipoca", "🦖": "nori", "🐝": "sol",
  "🚀": "astro", "⚡": "byte", "🔥": "brasa", "🌊": "nori", "🌟": "sol"
};

/** Local portrait asset with a stable ID and a fallback for v1 profiles. */
export function avatarImage(avatarId: string | null | undefined, className = "avatar-portrait"): HTMLImageElement {
  const resolvedId = avatarId && AVATAR_BY_ID.has(avatarId)
    ? avatarId
    : LEGACY_AVATARS[avatarId ?? ""] ?? "lume";
  const avatar = AVATAR_BY_ID.get(resolvedId) ?? AVATARS[0];
  return el("img", {
    class: className,
    src: `./avatars/${avatar.id}.webp`,
    alt: `Avatar ${avatar.name}`,
    loading: "lazy",
    decoding: "async"
  });
}

export function reducedMotionEnabled(): boolean {
  return document.body.classList.contains("reduce-motion") ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

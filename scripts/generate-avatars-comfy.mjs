/**
 * Regenerate the Quiz Multiplayer mascot portraits with the models already
 * installed in Herbert's local ComfyUI. This script has no npm dependencies.
 *
 * Run after ComfyUI is available at http://127.0.0.1:5175:
 *   node scripts/generate-avatars-comfy.mjs
 *
 * Optional overrides: COMFYUI_URL and COMFYUI_ROOT.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const COMFYUI_URL = process.env.COMFYUI_URL ?? "http://127.0.0.1:5175";
const COMFYUI_ROOT = process.env.COMFYUI_ROOT ?? "C:\\Herbert\\Comfyui";
const PYTHON = join(COMFYUI_ROOT, "python_embeded", "python.exe");
const OUTPUT = join(COMFYUI_ROOT, "ComfyUI", "output");
const TARGET = resolve("public", "avatars");

const avatars = [
  { id: "lume", seed: 3281041, character: "a small friendly violet astronaut cat with pearl-white helmet, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "pipoca", seed: 3281042, character: "a small friendly coral-pink axolotl astronaut with soft feathery gills, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "kiwi", seed: 3281043, character: "a small friendly lime-green frog astronaut with tiny freckles, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "brasa", seed: 3281044, character: "a small friendly orange fox astronaut with a cream muzzle, upright ears, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "nori", seed: 3281045, character: "a small friendly teal baby-dragon astronaut with rounded horns, tiny lilac winglets, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "sol", seed: 3281046, character: "a small friendly sunshine-yellow robot astronaut with a rounded cream face plate, two bright digital eyes, rosy cheek lights, and a tiny gold star badge" },
  { id: "astro", seed: 3281047, character: "a small friendly periwinkle owl astronaut with a round cream face, tiny feather tufts, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "figo", seed: 3281048, character: "a small friendly mint-green sloth astronaut with a cream muzzle, soft sleepy eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "amora", seed: 3281049, character: "a small friendly berry-purple raccoon astronaut with soft dark mask markings, bright curious eyes, rosy cheeks, and a tiny gold star badge" },
  { id: "byte", seed: 3281050, character: "a small friendly cobalt-blue gecko astronaut with lilac spots, bright curious eyes, rosy cheeks, and a tiny gold star badge" }
];

const delay = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function promptFor(character) {
  return `A polished 3D collectible toy mascot for a playful quiz game: ${character}, wearing a tidy navy-and-lavender space suit. Centered full-body portrait, front-facing, cheerful confident expression, large expressive eyes, rounded toy-like head occupying most of the square, entire figure visible with a little breathing room, no crop, clean sculpted vinyl material, subtle studio key light from upper left, soft lavender halo behind the character on a smooth pale peach background. One character only, simple readable silhouette, no text, no letters, no watermark, square composition.`;
}

function workflow(avatar) {
  const prompt = promptFor(avatar.character);
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "qwen_image_2.1_bf16.safetensors", weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: "qwen3vl_8b_int8_convrot.safetensors", type: "qwen_image", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: "qwen_image_2.1_vae_bf16.safetensors" } },
    "4": { class_type: "TextEncodeQwenImage21", inputs: {
      clip: ["2", 0], prompt,
      negative_prompt: "words, letters, logos, extra heads, extra limbs, cropped ears, multiple characters",
      resolution: 1024, images: [], vae: ["3", 0]
    } },
    "5": { class_type: "QwenImage21Cache", inputs: { model: ["1", 0], device: "auto", dtype: "default" } },
    "6": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024, batch_size: 1 } },
    "7": { class_type: "KSampler", inputs: {
      model: ["5", 0], positive: ["4", 0], negative: ["4", 1], latent_image: ["6", 0],
      seed: avatar.seed, steps: 25, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1
    } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["3", 0] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: `quiz-avatar-${avatar.id}` } }
  };
}

async function submit(avatar) {
  const response = await fetch(`${COMFYUI_URL}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: workflow(avatar) })
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`${avatar.id}: ComfyUI rejected the workflow: ${JSON.stringify(body)}`);
  process.stdout.write(`${avatar.id}: queued ${body.prompt_id}\n`);

  const started = Date.now();
  while (Date.now() - started < 5 * 60 * 1000) {
    await delay(1200);
    const historyResponse = await fetch(`${COMFYUI_URL}/history/${body.prompt_id}`);
    if (!historyResponse.ok) continue;
    const history = await historyResponse.json();
    const item = history[body.prompt_id];
    const image = item?.outputs?.["9"]?.images?.[0];
    if (image) return image;
    if (item?.status?.status_str === "error") {
      throw new Error(`${avatar.id}: ComfyUI execution failed: ${JSON.stringify(item.status.messages)}`);
    }
  }
  throw new Error(`${avatar.id}: timed out waiting for ComfyUI`);
}

async function convert(image, avatar) {
  const source = join(OUTPUT, image.subfolder ?? "", image.filename);
  const target = join(TARGET, `${avatar.id}.webp`);
  if (!existsSync(source)) throw new Error(`${avatar.id}: ComfyUI output not found: ${source}`);
  const python = String.raw`
from PIL import Image
from pathlib import Path
import sys
source, target = map(Path, sys.argv[1:3])
image = Image.open(source).convert("RGB")
image = image.resize((512, 512), Image.Resampling.LANCZOS)
image.save(target, "WEBP", quality=90, method=6)
print(f"saved {target} ({target.stat().st_size} bytes, {image.width}x{image.height})")
`;
  const result = spawnSync(PYTHON, ["-c", python, source, target], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${avatar.id}: WebP conversion failed: ${result.stderr || result.error}`);
  process.stdout.write(result.stdout);
}

async function main() {
  if (!existsSync(PYTHON)) throw new Error(`ComfyUI Python not found: ${PYTHON}`);
  const ready = await fetch(`${COMFYUI_URL}/system_stats`).then((r) => r.ok).catch(() => false);
  if (!ready) throw new Error(`ComfyUI is unavailable at ${COMFYUI_URL}. Start the local server first.`);

  const { mkdir } = await import("node:fs/promises");
  await mkdir(TARGET, { recursive: true });
  for (const avatar of avatars) {
    const image = await submit(avatar);
    await convert(image, avatar);
  }
  process.stdout.write(`Generated ${avatars.length} local avatar portraits in ${TARGET}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});

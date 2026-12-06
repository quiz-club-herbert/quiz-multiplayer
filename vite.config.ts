import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  resolve: { alias: { "@": resolve(__dirname, "src") } },
  server: { port: 5173 },
  build: { target: "es2022", outDir: "dist" }
});

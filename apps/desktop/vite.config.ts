import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

const root = import.meta.dirname;

/** The font packages offer WOFF as well; every webview the app runs in reads WOFF2. */
const woff2Only: Plugin = {
  name: "woff2-only",
  generateBundle(_options, bundle) {
    for (const file of Object.keys(bundle)) if (file.endsWith(".woff")) delete bundle[file];
  },
};

// See https://tauri.app/ — Tauri drives Vite via beforeDevCommand/beforeBuildCommand.
export default defineConfig({
  plugins: [react(), woff2Only],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      "@": resolve(root, "src"),
      "@bindings": resolve(root, "../../packages/ns-bindings/src"),
    },
  },
  build: {
    target: "es2021",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    // The content policy allows fonts only as files of the app, never inlined.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
});

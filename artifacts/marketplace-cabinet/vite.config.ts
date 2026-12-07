import path from "path";
import { brotliCompressSync, constants } from "node:zlib";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const port = Number(process.env.PORT) || 3000;
const basePath = process.env.BASE_PATH || "/";

export default defineConfig({
  base: basePath,
  plugins: [react(), tailwindcss(), {
    name: "compressed-public-assets",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (!/^assets\/.+\.(?:js|css)$/.test(output.fileName)) continue;
        const source = output.type === "chunk" ? output.code : output.source;
        if (Buffer.byteLength(source) < 4096) continue;
        this.emitFile({ type: "asset", fileName: output.fileName + ".br", source: brotliCompressSync(source, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
        }) });
      }
    },
  }],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@assets": path.resolve(import.meta.dirname, "..", "..", "attached_assets"),
    },
    dedupe: ["react", "react-dom"],
  },
  root: path.resolve(import.meta.dirname),
  build: { outDir: path.resolve(import.meta.dirname, "dist/public"), emptyOutDir: true },
  server: {
    port, strictPort: false, host: true, allowedHosts: true,
    proxy: { "/api": { target: process.env.API_PROXY_TARGET || "http://127.0.0.1:3001", changeOrigin: false } },
    fs: { strict: true },
  },
  preview: { port, host: true, allowedHosts: true },
});

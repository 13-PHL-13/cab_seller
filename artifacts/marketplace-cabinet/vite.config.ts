import path from "path";
import { readFile, writeFile } from "node:fs/promises";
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
    async writeBundle(options, bundle) {
      if (!options.dir) return;
      const directory = options.dir;
      const assets = Object.keys(bundle).filter(name => /^assets\/.+\.(?:js|css)$/.test(name));
      // Read committed build output after Vite has replaced its preload markers.
      await Promise.all(assets.map(async name => {
        const file = path.join(directory, name);
        const source = await readFile(file);
        if (source.length < 4096) return;
        await writeFile(file + ".br", brotliCompressSync(source, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
        }));
      }));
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
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"), emptyOutDir: true,
    // Browsers may already hold the previous compressed response as immutable.
    rollupOptions: { output: {
      entryFileNames: "assets/[name]-r2-[hash].js",
      chunkFileNames: "assets/[name]-r2-[hash].js",
      assetFileNames: "assets/[name]-r2-[hash][extname]",
    } },
  },
  server: {
    port, strictPort: false, host: true, allowedHosts: true,
    proxy: { "/api": { target: process.env.API_PROXY_TARGET || "http://127.0.0.1:3001", changeOrigin: false } },
    fs: { strict: true },
  },
  preview: { port, host: true, allowedHosts: true },
});

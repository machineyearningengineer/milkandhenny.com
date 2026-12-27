import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** One self-contained file, so the server image can update the database without the source tree. */
export default defineConfig({
  publicDir: false,
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  ssr: { noExternal: true, external: ["pg-native"] },
  build: {
    ssr: "scripts/migrate-database.ts",
    outDir: ".output/migrate",
    emptyOutDir: false,
    target: "node22",
    rollupOptions: { output: { entryFileNames: "index.mjs", codeSplitting: false } },
  },
});

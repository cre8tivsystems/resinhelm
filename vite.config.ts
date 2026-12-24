import { defineConfig } from "vite";
import { DEFAULT_PORT, HOST } from "./src/server/config.ts";

export default defineConfig({
  root: "src/web",
  build: {
    outDir: "../../dist/web",
    emptyOutDir: true,
  },
  server: {
    host: HOST,
    proxy: {
      "/api": `http://${HOST}:${DEFAULT_PORT}`,
    },
  },
});

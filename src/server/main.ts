import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { HOST, readPort } from "./config.ts";

const app = buildApp({
  webRoot: fileURLToPath(new URL("../../dist/web", import.meta.url)),
  logger: true,
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ host: HOST, port: readPort(process.env.RESINHELM_PORT) });

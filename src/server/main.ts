import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { buildApp } from "./app.ts";
import { HOST, readPort } from "./config.ts";

const app = buildApp({ logger: true });

// Registered here, not in buildApp: Jest can't load this plugin on Node 22.
app.register(fastifyStatic, {
  root: fileURLToPath(new URL("../../dist/web", import.meta.url)),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ host: HOST, port: readPort(process.env.RESINHELM_PORT) });

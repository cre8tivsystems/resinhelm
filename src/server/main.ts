import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { buildApp } from "./app.ts";
import { HOST, readDataFolder, readPort } from "./config.ts";
import { PrinterRegistry } from "./printers/printer-registry.ts";
import { sdcp3Protocol } from "./printers/sdcp3.ts";

const dataFolder = readDataFolder(process.env.RESINHELM_DATA);
// For development: contacts only a simulated printer on this computer, and
// keeps its own list, so that no real printer is reached by accident.
const simulatorOnly = process.env.RESINHELM_SIMULATOR === "1";
const registry = simulatorOnly
  ? new PrinterRegistry({
      dataFolder: join(dataFolder, "simulator"),
      protocol: sdcp3Protocol({ routes: [{ from: HOST, to: HOST }] }),
      isAllowed: (address) => address === HOST,
    })
  : new PrinterRegistry({ dataFolder, protocol: sdcp3Protocol() });
const app = buildApp({ registry, logger: true });
// Registered here, not in buildApp: Jest can't load this plugin on Node 22.
app.register(fastifyStatic, {
  root: fileURLToPath(new URL("../../dist/web", import.meta.url)),
});
app.addHook("onClose", async () => registry.stop());
registry.start();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ host: HOST, port: readPort(process.env.RESINHELM_PORT) });

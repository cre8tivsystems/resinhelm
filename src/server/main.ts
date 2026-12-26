import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import {
  SIMULATED_CAMERA_PORT,
  SIMULATED_FFMPEG,
} from "../simulator/simulated-camera.ts";
import { Access } from "./access/access.ts";
import { buildApp } from "./app.ts";
import { Cameras } from "./camera/cameras.ts";
import {
  HOST,
  readCameraPorts,
  readDataFolder,
  readHost,
  readPort,
} from "./config.ts";
import { PrinterRegistry } from "./printers/printer-registry.ts";
import { sdcp3Protocol } from "./printers/sdcp3.ts";

const dataFolder = readDataFolder(process.env.RESINHELM_DATA);
const access = new Access(dataFolder);
const host = readHost(process.env.RESINHELM_HOST, access.loginRequired);
// For development: contacts only a simulated printer on this computer, and
// keeps its own list, so that no real printer is reached by accident.
const simulatorOnly = process.env.RESINHELM_SIMULATOR === "1";
const registry = simulatorOnly
  ? new PrinterRegistry({
      dataFolder: join(dataFolder, "simulator"),
      protocol: sdcp3Protocol({
        routes: [{ from: HOST, to: HOST }],
        cameraPort: SIMULATED_CAMERA_PORT,
      }),
      isAllowed: (address) => address === HOST,
    })
  : new PrinterRegistry({ dataFolder, protocol: sdcp3Protocol() });
const cameras = new Cameras({
  registry,
  command: simulatorOnly ? SIMULATED_FFMPEG : undefined,
  ports: readCameraPorts(process.env.RESINHELM_CAMERA_PORTS),
  log: (message) => app.log.warn(message),
});
const app = buildApp({ registry, cameras, access, logger: true });
// Registered here, not in buildApp: Jest can't load this plugin on Node 22.
app.register(async (files) => {
  // The login form is part of these files, and they hold nothing private.
  files.addHook("onRoute", (route) => {
    route.config = { ...route.config, open: true };
  });
  files.register(fastifyStatic, {
    root: fileURLToPath(new URL("../../dist/web", import.meta.url)),
  });
});
app.addHook("onClose", async () => registry.stop());
registry.start();
void cameras.check();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ host, port: readPort(process.env.RESINHELM_PORT) });

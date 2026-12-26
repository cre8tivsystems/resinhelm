import { SIMULATED_CAMERA_PORT } from "./simulated-camera.ts";
import { SimulatedPrinter } from "./simulated-printer.ts";

const printer = new SimulatedPrinter({
  port: 3030,
  discoveryPort: 3000,
  cameraPort: SIMULATED_CAMERA_PORT,
});

const SCENES: Record<string, () => Promise<void> | void> = {
  print: () => printer.playPrint(),
  finish: () => printer.playFinish(),
  "power-cycle": () => printer.playPowerCycle(),
  silent: () => printer.goSilent(),
};

const [name = "print"] = process.argv.slice(2);
const scene = SCENES[name];
if (scene === undefined) {
  console.error(`Choose one of: ${Object.keys(SCENES).join(", ")}`);
  process.exit(1);
}

process.once("SIGINT", () => process.exit());
await printer.start();
console.log(
  `Simulated printer on 127.0.0.1:${printer.port}. Playing "${name}" every 30 seconds.`,
);
for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 30_000));
  await scene();
}

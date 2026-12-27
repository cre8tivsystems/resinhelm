import { setTimeout as sleep } from "node:timers/promises";
import type {
  FoundPrinter,
  PrinterDriver,
  PrinterProtocol,
} from "../server/printers/driver.ts";
import { Sdcp3Driver } from "../server/printers/sdcp3-driver.ts";
import { SimulatedPrinter } from "./simulated-printer.ts";

const TIMING = {
  statusEveryMs: 50,
  attributesEveryMs: 100,
  silenceLimitMs: 400,
  retryMinMs: 20,
  retryMaxMs: 100,
};

/**
 * For tests: several simulated printers with pretend addresses. The drivers and
 * connections are real, but never leave this computer.
 */
export class SimulatedNetwork implements PrinterProtocol {
  /** Which printer has which address now. */
  printers = new Map<string, SimulatedPrinter>();
  searches = 0;
  private readonly all: SimulatedPrinter[] = [];

  /** Switches on a new printer. Its name is its mainboard ID. */
  async add(address: string, mainboardId: string): Promise<SimulatedPrinter> {
    const printer = new SimulatedPrinter({ mainboardId, name: mainboardId });
    await printer.start();
    this.all.push(printer);
    this.printers.set(address, printer);
    return printer;
  }

  async stop(): Promise<void> {
    await Promise.all(this.all.map((printer) => printer.stop()));
  }

  async search(): Promise<FoundPrinter[]> {
    this.searches++;
    return [...this.printers].map(([address, printer]) =>
      describe(address, printer),
    );
  }

  async identify(address: string): Promise<FoundPrinter | null> {
    const printer = this.printers.get(address);
    await sleep(10);
    return printer === undefined ? null : describe(address, printer);
  }

  createDriver(address: string, mainboardId: string): PrinterDriver {
    return new Sdcp3Driver({
      host: "127.0.0.1",
      // Nothing listens on port 1.
      port: this.printers.get(address)?.port ?? 1,
      cameraPort: this.printers.get(address)?.camera.port ?? 1,
      mainboardId,
      timing: TIMING,
    });
  }
}

function describe(address: string, printer: SimulatedPrinter): FoundPrinter {
  const { mainboardId, name } = printer;
  return { address, mainboardId, name, model: "Test model" };
}

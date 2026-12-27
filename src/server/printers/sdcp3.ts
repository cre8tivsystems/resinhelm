import type { FoundPrinter, PrinterProtocol } from "./driver.ts";
import {
  broadcastRoutes,
  type Route,
  searchPrinters,
} from "./sdcp3-discovery.ts";
import { Sdcp3Driver, type Timing } from "./sdcp3-driver.ts";

export interface Sdcp3ProtocolOptions {
  /** Where to send discovery requests. Every network adapter when left out. */
  routes?: Route[];
  port?: number;
  discoveryPort?: number;
  cameraPort?: number;
  /** How long to wait for answers. */
  waitMs?: number;
  timing?: Partial<Timing>;
}

/** Finds and connects to SDCP 3 printers. */
export function sdcp3Protocol(
  options: Sdcp3ProtocolOptions = {},
): PrinterProtocol {
  const {
    routes,
    port,
    discoveryPort,
    cameraPort,
    waitMs = 5_000,
    timing,
  } = options;
  return {
    search: (signal) =>
      searchPrinters({
        // Read again each time, because adapters come and go.
        routes: routes ?? broadcastRoutes(),
        port: discoveryPort,
        waitMs,
        signal,
      }),

    // Discovery can be blocked where a connection is not, and we don't know
    // whether every printer answers a connection that doesn't give its ID.
    async identify(address) {
      const done = new AbortController();
      const asked = searchPrinters({
        routes: [{ to: address }],
        port: discoveryPort,
        waitMs,
        signal: done.signal,
        direct: true,
      }).then(([printer]) => printer ?? Promise.reject(new Error("No answer")));
      const connected = readIdentity(
        new Sdcp3Driver({ host: address, port, timing }),
        address,
        waitMs,
        done.signal,
      );
      try {
        return await Promise.any([asked, connected]);
      } catch {
        return null;
      } finally {
        done.abort();
      }
    },

    createDriver: (address, mainboardId) =>
      new Sdcp3Driver({ host: address, port, cameraPort, mainboardId, timing }),
  };
}

/** Connects just long enough to learn which printer this is. */
function readIdentity(
  driver: Sdcp3Driver,
  address: string,
  waitMs: number,
  signal: AbortSignal,
): Promise<FoundPrinter> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      const { mainboardId, name, model } = driver.snapshot;
      driver.stop();
      if (mainboardId === null) reject(new Error("No answer"));
      else resolve({ address, mainboardId, name, model });
    };
    const timer = setTimeout(finish, waitMs);
    signal.addEventListener("abort", finish);
    // The name and model arrive together. Some printers may have no name.
    driver.onUpdate(({ mainboardId, name, model }) => {
      if (mainboardId !== null && (name ?? model) !== null) finish();
    });
    driver.start();
  });
}

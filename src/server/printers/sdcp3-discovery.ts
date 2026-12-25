import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import type { FoundPrinter } from "./driver.ts";

const DISCOVERY_PORT = 3000;
const REQUEST = "M99999";
/** A single request sometimes gets no reply, so it is sent this many times. */
const REPEATS = 4;

export interface Route {
  /** The local address to send from. The system chooses when left out. */
  from?: string;
  to: string;
}

export interface SearchOptions {
  routes: Route[];
  /** How long to listen in all. The requests are spread over most of it. */
  waitMs?: number;
  port?: number;
  signal?: AbortSignal;
  /** Asks single addresses instead of the network, and ends at the first answer. */
  direct?: boolean;
}

/**
 * A broadcast leaves through one network adapter only, which may be a VPN or a
 * virtual machine. So there is a route for each adapter: to every address, and
 * to its own network, because some systems drop the first kind.
 */
export function broadcastRoutes(adapters = networkInterfaces()): Route[] {
  return Object.values(adapters)
    .flatMap((addresses) => addresses ?? [])
    .filter(({ family, internal }) => family === "IPv4" && !internal)
    .flatMap(({ address, netmask }) => [
      { from: address, to: "255.255.255.255" },
      { from: address, to: networkBroadcast(address, netmask) },
    ]);
}

function networkBroadcast(address: string, netmask: string): string {
  const mask = netmask.split(".").map(Number);
  return address
    .split(".")
    .map((part, index) => Number(part) | (~(mask[index] ?? 255) & 255))
    .join(".");
}

/** Asks for printers on every route. Each printer is listed once. */
export async function searchPrinters(
  options: SearchOptions,
): Promise<FoundPrinter[]> {
  if (options.routes.length === 0) {
    throw new Error("This computer has no network connection");
  }
  const found = new Map<string, FoundPrinter>();
  const results = await Promise.allSettled(
    options.routes.map((route) => ask(route, options, found)),
  );
  // One adapter that can't send is normal. If none can, the user should know.
  const failed = results.filter((result) => result.status === "rejected");
  if (failed[0] !== undefined && failed.length === results.length) {
    throw failed[0].reason;
  }
  return [...found.values()];
}

/** Fails only if no request could be sent. */
function ask(
  route: Route,
  { waitMs = 5_000, port = DISCOVERY_PORT, signal, direct }: SearchOptions,
  found: Map<string, FoundPrinter>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    const timers: NodeJS.Timeout[] = [];
    let bound = false;
    let sent = false;
    let ended = false;
    let failure: Error | undefined;

    const end = () => {
      if (ended) return;
      ended = true;
      for (const timer of timers) clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      socket.close();
      if (failure !== undefined && !sent) reject(failure);
      else resolve();
    };
    const send = () => {
      socket.send(REQUEST, port, route.to, (error) => {
        if (error) failure = error;
        else sent = true;
      });
    };

    socket.on("error", (error) => {
      failure = error;
      // Later errors are about one request. Another may still get an answer.
      if (!bound) end();
    });
    socket.on("message", (data, { address }) => {
      if (direct && address !== route.to) return;
      const printer = parseReply(String(data), address);
      if (printer === null) return;
      found.set(printer.mainboardId, printer);
      if (direct) end();
    });
    if (signal?.aborted) {
      end();
      return;
    }
    signal?.addEventListener("abort", end);
    socket.bind(0, route.from, () => {
      if (ended) return;
      bound = true;
      socket.setBroadcast(true);
      for (let i = 0; i < REPEATS; i++) {
        timers.push(setTimeout(send, (i * waitMs) / (REPEATS + 1)));
      }
      timers.push(setTimeout(end, waitMs));
    });
  });
}

/** Reads a reply. Null for anything that is not from a printer. */
export function parseReply(text: string, address: string): FoundPrinter | null {
  let data: Record<string, unknown> | undefined;
  try {
    data = JSON.parse(text)?.Data;
  } catch {
    return null;
  }
  const mainboardId = nonEmpty(data?.MainboardID);
  if (mainboardId === null) return null;
  return {
    // Where the reply came from, not the address that the printer claims.
    address,
    mainboardId,
    name: nonEmpty(data?.Name),
    model: nonEmpty(data?.MachineName),
  };
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

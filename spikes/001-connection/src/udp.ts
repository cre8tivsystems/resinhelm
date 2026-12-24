import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { isObject } from "./sdcp.ts";

export interface Found {
  ip: string;
  connectionId: string;
  mainboardId: string;
  name: string;
  model: string;
  firmware: string;
  protocol: string;
}

export function parseReply(text: string, from: string): Found | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(raw) || !isObject(raw.Data)) return undefined;
  const d = isObject(raw.Data.Attributes) ? { ...raw.Data, ...raw.Data.Attributes } : raw.Data;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (!str(d.MainboardID)) return undefined;
  return {
    ip: from,
    connectionId: str(raw.Id),
    mainboardId: str(d.MainboardID),
    name: str(d.Name),
    model: str(d.MachineName),
    firmware: str(d.FirmwareVersion),
    protocol: str(d.ProtocolVersion),
  };
}

export interface Route {
  /** Local address to send from; undefined lets the system choose. */
  from: string | undefined;
  to: string;
}

/**
 * A computer with a VPN, Docker or virtual machines has several network
 * adapters, and a plain broadcast leaves through only one of them. So send one
 * from every adapter.
 */
export function routes(target: string, adapters = networkInterfaces()): Route[] {
  if (target !== "255.255.255.255") return [{ from: undefined, to: target }];
  const list: Route[] = [];
  for (const address of Object.values(adapters).flatMap((a) => a ?? [])) {
    if (address.family !== "IPv4" || address.internal) continue;
    const ip = address.address.split(".").map(Number);
    const mask = address.netmask.split(".").map(Number);
    const subnet = ip.map((part, i) => part | (~(mask[i] ?? 255) & 255)).join(".");
    list.push({ from: address.address, to: target });
    if (subnet !== address.address) list.push({ from: address.address, to: subnet });
  }
  return list.length > 0 ? list : [{ from: undefined, to: target }];
}

/** Ask one address, or the whole network with a broadcast address, who is there. */
export async function find(target: string, waitMs = 5000, port = 3000): Promise<Found[]> {
  const found = new Map<string, Found>();
  const errors: Error[] = [];
  const all = routes(target);
  await Promise.all(all.map((route) => ask(route, waitMs, port, found).catch((err: Error) => errors.push(err))));
  // One adapter failing is normal; every one failing is worth reporting.
  if (errors.length === all.length && errors[0]) throw errors[0];
  return [...found.values()];
}

function ask(route: Route, waitMs: number, port: number, found: Map<string, Found>): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    const timers: NodeJS.Timeout[] = [];
    let failure: Error | undefined;
    let sent = false;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      timers.forEach(clearTimeout);
      socket.close();
      if (failure && !sent) reject(failure);
      else resolve();
    };
    socket.on("error", (err) => {
      failure = err;
      end();
    });
    socket.on("message", (msg, from) => {
      const printer = parseReply(msg.toString("utf8"), from.address);
      if (!printer) return;
      found.set(printer.mainboardId, printer);
      if (from.address === route.to) end(); // asked one printer, got its answer
    });
    socket.bind(0, route.from, () => {
      socket.setBroadcast(true);
      const send = () =>
        socket.send("M99999", port, route.to, (err) => {
          if (err) failure = err;
          else sent = true;
        });
      // Printers on Wi-Fi can miss a message, so ask a few times.
      for (const delay of [0, 0.2, 0.4, 0.6]) timers.push(setTimeout(send, delay * waitMs));
      timers.push(setTimeout(end, waitMs));
    });
  });
}

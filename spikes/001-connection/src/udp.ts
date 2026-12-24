import { createSocket } from "node:dgram";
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

/** Ask one address, or the whole network with a broadcast address, who is there. */
export function find(target: string, waitMs = 3000, port = 3000): Promise<Found[]> {
  return new Promise((resolve, reject) => {
    const found = new Map<string, Found>();
    const socket = createSocket("udp4");
    socket.on("error", (err) => {
      socket.close();
      reject(err);
    });
    socket.on("message", (msg, from) => {
      const printer = parseReply(msg.toString("utf8"), from.address);
      if (printer) found.set(printer.mainboardId, printer);
    });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      socket.send("M99999", port, target, (err) => {
        if (err) socket.emit("error", err);
        else
          setTimeout(() => {
            socket.close();
            resolve([...found.values()]);
          }, waitMs);
      });
    });
  });
}

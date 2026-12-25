import { fileURLToPath } from "node:url";

/** Only this computer can connect. Network access waits for login (issue #6). */
export const HOST = "127.0.0.1";

export const DEFAULT_PORT = 4780;

/** Everything the service saves goes in this folder. */
export function readDataFolder(value: string | undefined): string {
  return value || fileURLToPath(new URL("../../data", import.meta.url));
}

/** Reads the port from RESINHELM_PORT, or uses the default when it is not set. */
export function readPort(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("RESINHELM_PORT must be a whole number from 1 to 65535");
  }
  return port;
}

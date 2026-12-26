import { isIPv4 } from "node:net";
import { fileURLToPath } from "node:url";

/** This computer. Unless RESINHELM_HOST is set, only it can connect. */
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

/**
 * Reads the address to listen on from RESINHELM_HOST. Refuses every address
 * that other computers may reach while no password is set.
 */
export function readHost(
  value: string | undefined,
  hasPassword: boolean,
): string {
  const host = value || HOST;
  const isLocal =
    host === "localhost" ||
    host === "::1" ||
    (isIPv4(host) && host.startsWith("127."));
  if (isLocal || hasPassword) return host;
  throw new Error(
    `Set a password before listening on ${host}, because other computers could connect. Run: npm run password`,
  );
}

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@jest/globals";
import { DEFAULT_PORT, readPort } from "./config.ts";

describe("port setting", () => {
  test("uses the default when it is not set", () => {
    expect(readPort(undefined)).toBe(DEFAULT_PORT);
    expect(readPort("")).toBe(DEFAULT_PORT);
  });

  test("accepts a valid port", () => {
    expect(readPort("8080")).toBe(8080);
  });

  test.each(["0", "65536", "80.5", "abc"])("refuses %s", (value) => {
    expect(() => readPort(value)).toThrow("RESINHELM_PORT");
  });
});

/** Asks the operating system for a port that is free now. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (address === null || typeof address === "string") {
    throw new Error("No port was assigned");
  }
  return address.port;
}

/** Runs a check against the real service, with a data folder of its own. */
async function withService(
  settings: Record<string, string>,
  check: (port: number) => Promise<void>,
): Promise<void> {
  const port = await freePort();
  const dataFolder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  const service: ChildProcess = spawn(process.execPath, [main], {
    env: {
      ...process.env,
      RESINHELM_PORT: String(port),
      // An empty folder: a developer's own printers must not be contacted.
      RESINHELM_DATA: dataFolder,
      RESINHELM_SIMULATOR: "",
      ...settings,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(service, "exit");
  try {
    let listening = false;
    if (service.stdout === null) throw new Error("No output");
    for await (const line of createInterface({ input: service.stdout })) {
      if (line.includes("Server listening at")) {
        listening = true;
        break;
      }
    }
    expect(listening).toBe(true);
    await check(port);
  } finally {
    service.kill();
    await exited;
    rmSync(dataFolder, { recursive: true });
  }
}

async function addPrinter(port: number, address: string): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/printers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address }),
  });
  return response.json();
}

test("the started service answers on this computer only", async () => {
  await withService({}, async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(await addPrinter(port, "127.0.0.1")).toMatchObject({
      code: "address_not_allowed",
    });

    const networkAddresses = Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter((address) => address.family === "IPv4" && !address.internal);
    await Promise.all(
      networkAddresses.map(({ address }) =>
        expect(
          fetch(`http://${address}:${port}/api/v1/health`, {
            signal: AbortSignal.timeout(2000),
          }),
        ).rejects.toThrow(),
      ),
    );
  });
}, 30_000);

test("with RESINHELM_SIMULATOR=1 it refuses the network's printers", async () => {
  await withService({ RESINHELM_SIMULATOR: "1" }, async (port) => {
    expect(await addPrinter(port, "10.0.0.1")).toMatchObject({
      code: "address_not_allowed",
    });
  });
}, 30_000);

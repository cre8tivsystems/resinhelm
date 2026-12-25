import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "@jest/globals";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.ts";
import { DEFAULT_PORT, HOST, readPort } from "./config.ts";

describe("health", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  test("GET /api/v1/health answers ok", async () => {
    app = buildApp();
    // Not app.inject: Jest can't load it on Node 22.
    const url = await app.listen({ host: HOST, port: 0 });
    const response = await fetch(`${url}/api/v1/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});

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

test("the started service answers on this computer only", async () => {
  const port = await freePort();
  const dataFolder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  const service = spawn(process.execPath, [main], {
    env: {
      ...process.env,
      RESINHELM_PORT: String(port),
      // An empty folder: a developer's own printers must not be contacted.
      RESINHELM_DATA: dataFolder,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(service, "exit");

  try {
    let listening = false;
    for await (const line of createInterface({ input: service.stdout })) {
      if (line.includes("Server listening at")) {
        listening = true;
        break;
      }
    }
    expect(listening).toBe(true);

    const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    expect(await response.json()).toEqual({ status: "ok" });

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
  } finally {
    service.kill();
    await exited;
    rmSync(dataFolder, { recursive: true });
  }
}, 30_000);

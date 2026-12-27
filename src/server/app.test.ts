import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@jest/globals";
import { DEFAULT_PORT, readCameraPorts, readHost, readPort } from "./config.ts";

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

describe("camera ports setting", () => {
  test("accepts a range, or nothing", () => {
    expect(readCameraPorts("14780-14799")).toEqual({
      first: 14780,
      last: 14799,
    });
    expect(readCameraPorts(undefined)).toBeNull();
    expect(readCameraPorts("")).toBeNull();
  });

  test.each(["14780", "0-10", "20-10", "10-10", "10-65536", "a-b", "1-2-3"])(
    "refuses %s",
    (value) => {
      expect(() => readCameraPorts(value)).toThrow("RESINHELM_CAMERA_PORTS");
    },
  );
});

describe("host setting", () => {
  test.each([undefined, "", "127.0.0.1", "127.0.0.2", "::1", "localhost"])(
    "%s needs no password",
    (value) => {
      expect(readHost(value, false)).toBe(value || "127.0.0.1");
    },
  );

  test.each(["0.0.0.0", "::", "192.168.1.5", "127.example.com", "printers"])(
    "%s needs a password",
    (value) => {
      expect(() => readHost(value, false)).toThrow("npm run password");
      expect(readHost(value, true)).toBe(value);
    },
  );
});

/** Runs one of our programs to its end. */
async function run(
  file: string,
  settings: Record<string, string>,
  input = "",
): Promise<{ code: number | null; output: string }> {
  const program = spawn(
    process.execPath,
    [fileURLToPath(new URL(file, import.meta.url))],
    { env: { ...process.env, ...settings } },
  );
  let output = "";
  for (const stream of [program.stdout, program.stderr]) {
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  program.stdin.end(input);
  const [code] = await once(program, "close");
  return { code, output };
}

test("it doesn't start on the network without a password", async () => {
  const folder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  try {
    const { code, output } = await run("./main.ts", {
      RESINHELM_HOST: "0.0.0.0",
      RESINHELM_PORT: String(await freePort()),
      RESINHELM_DATA: folder,
      RESINHELM_SIMULATOR: "1",
    });
    expect(code).toBe(1);
    expect(output).toContain("Set a password before listening on 0.0.0.0");
    expect(output).not.toContain("Server listening");
  } finally {
    rmSync(folder, { recursive: true });
  }
}, 30_000);

test("the password command sets it, and the service then needs it", async () => {
  await withService(
    { RESINHELM_SIMULATOR: "1" },
    async (port) => {
      const url = `http://127.0.0.1:${port}`;
      expect((await fetch(`${url}/api/v1/printers`)).status).toBe(401);
      expect((await fetch(`${url}/api/v1/health`)).status).toBe(200);
      // The page has the login form, so it loads.
      const page = await fetch(url);
      expect(page.status).toBe(200);
      const script = /src="([^"]+\.js)"/.exec(await page.text())?.[1];
      expect((await fetch(`${url}${script}`)).status).toBe(200);
      const login = await fetch(`${url}/api/v1/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "correct horse battery" }),
      });
      expect(login.status).toBe(200);
    },
    async (folder) => {
      const settings = { RESINHELM_DATA: folder };
      const short = await run("./set-password.ts", settings, "short\n");
      expect(short).toMatchObject({ code: 1 });
      expect(short.output).toContain("at least 12 characters");
      expect(await run("./set-password.ts", settings)).toMatchObject({
        code: 1,
      });
      const set = await run(
        "./set-password.ts",
        settings,
        "correct horse battery\n",
      );
      expect(set).toMatchObject({ code: 0 });
      expect(set.output).not.toContain("horse");
    },
  );
}, 30_000);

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
  prepare?: (dataFolder: string) => Promise<void>,
): Promise<void> {
  const port = await freePort();
  const dataFolder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  await prepare?.(dataFolder);
  const main = fileURLToPath(new URL("./main.ts", import.meta.url));
  const service: ChildProcess = spawn(process.execPath, [main], {
    env: {
      ...process.env,
      RESINHELM_PORT: String(port),
      // An empty folder: a developer's own printers must not be contacted.
      RESINHELM_DATA: dataFolder,
      RESINHELM_SIMULATOR: "",
      RESINHELM_HOST: "",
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

import { createHash } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { SimulatedPrinter } from "../../simulator/simulated-printer.ts";
import type { PrinterSnapshot, PrinterState } from "./driver.ts";
import { retryDelay, Sdcp3Driver, type Timing } from "./sdcp3-driver.ts";

const FAST: Partial<Timing> = {
  statusEveryMs: 50,
  attributesEveryMs: 100,
  silenceLimitMs: 400,
  retryMinMs: 20,
  retryMaxMs: 100,
};

let printer: SimulatedPrinter;
let driver: Sdcp3Driver;
/** Each state once per change, in order. */
let states: PrinterState[];

beforeEach(async () => {
  printer = new SimulatedPrinter({ mainboardId: "test-board" });
  await printer.start();
  driver = connect(FAST);
});

afterEach(async () => {
  driver.stop();
  await printer.stop();
});

function connect(timing: Partial<Timing>): Sdcp3Driver {
  const created = new Sdcp3Driver({
    host: "127.0.0.1",
    port: printer.port,
    timing,
  });
  states = [created.snapshot.state];
  created.onUpdate(({ state }) => {
    if (states.at(-1) !== state) states.push(state);
  });
  return created;
}

async function until(
  check: (snapshot: PrinterSnapshot) => boolean,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check(driver.snapshot)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out. States so far: ${states.join(", ")}`);
    }
    await sleep(5);
  }
}

test("it reads status and attributes, and sends nothing else", async () => {
  expect(driver.snapshot).toMatchObject({
    state: "offline",
    lastUpdated: null,
  });
  driver.start();
  await until((s) => s.state === "idle" && s.name !== null);
  expect(driver.snapshot).toMatchObject({
    mainboardId: "test-board",
    name: "Simulated printer",
    model: "Saturn 4 Ultra 16K",
    releaseFilm: { used: 20_372, limit: 60_000 },
  });
  expect(driver.snapshot.lastUpdated).toBeInstanceOf(Date);

  await printer.playPrint({ layers: 2, stepMs: 20 });
  await until((s) => s.state === "complete");
  expect(new Set(printer.commands)).toEqual(new Set([0, 1]));
});

test("a full print goes through its states and is never stopped", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  await printer.playPrint({ layers: 3, stepMs: 20 });
  await until((s) => s.state === "complete");
  expect(states).toEqual([
    "offline",
    "idle",
    "checking_file",
    "preheating",
    "preparing",
    "printing",
    "stopping",
    "complete",
  ]);
  expect(driver.snapshot).toMatchObject({ layer: 3, progress: 1 });
});

test("a finish alone ends as complete", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  await printer.playFinish({ stepMs: 20 });
  await until((s) => s.state === "complete");
  expect(states).toEqual(["offline", "idle", "stopping", "complete"]);
});

test("it comes back after a power cycle, not ready before idle", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  const before = driver.snapshot.lastUpdated;

  const cycle = printer.playPowerCycle({ offMs: 200, selfCheckMs: 400 });
  await until((s) => s.state === "offline");
  expect(driver.snapshot.lastUpdated?.getTime()).toBeGreaterThanOrEqual(
    before?.getTime() ?? Number.POSITIVE_INFINITY,
  );
  expect(driver.snapshot.name).toBe("Simulated printer");

  await cycle;
  await until((s) => s.state === "idle");
  expect(states).toEqual(["offline", "idle", "offline", "not_ready", "idle"]);
});

test("a silent connection is replaced", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  expect(printer.connections).toBe(1);

  printer.goSilent();
  await until((s) => s.state === "offline");
  await until((s) => s.state === "idle");
  expect(printer.connections).toBe(2);
  await until(() => printer.openConnections === 1);
});

test("a connection that only sends attributes is replaced", async () => {
  printer.answering = false;
  driver.start();
  const attributes = '{"Topic":"sdcp/attributes/x","Attributes":{"Name":"x"}}';
  await until((s) => {
    printer.sendToAll(attributes);
    return s.name === "x" && printer.connections >= 2;
  });
  expect(states).toEqual(["offline"]);
});

test("an oversized message ends the connection, and the driver recovers", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  printer.sendToAll("x".repeat(1024 * 1024 + 1));
  await until(() => printer.connections === 2);
  await until((s) => s.state === "idle");
  expect(states).toEqual(["offline", "idle", "offline", "idle"]);
});

/** Completes the WebSocket handshake, then ignores everything it receives. */
async function frozenPrinter() {
  const counts = { accepted: 0, open: 0 };
  // Half-open, so that only the driver hanging up can end a connection.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    counts.accepted++;
    counts.open++;
    let counted = true;
    const ended = () => {
      if (counted) counts.open--;
      counted = false;
      socket.destroy();
    };
    socket.on("end", ended);
    socket.on("error", ended);
    socket.on("data", () => {});
    socket.once("data", (data) => {
      const key = /Sec-WebSocket-Key: (.+)\r\n/i.exec(String(data))?.[1];
      const accept = createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { counts, server, port: (server.address() as AddressInfo).port };
}

test("connections to a frozen printer are not left open", async () => {
  const { counts, server, port } = await frozenPrinter();
  driver = new Sdcp3Driver({
    host: "127.0.0.1",
    port,
    timing: { ...FAST, silenceLimitMs: 50 },
  });
  driver.start();
  await until(() => counts.accepted >= 4);
  expect(counts.open).toBeLessThanOrEqual(1);
  driver.stop();
  await until(() => counts.open === 0);
  server.close();
});

test("malformed messages change nothing", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  for (const text of ["{", "null", "pong", '{"Topic":"sdcp/status/x"}']) {
    printer.sendToAll(text);
  }
  printer.set({ machine: 1, print: 3 });
  await until((s) => s.state === "printing");
  expect(states).toEqual(["offline", "idle", "printing"]);
  expect(printer.connections).toBe(1);
});

test("another printer at the same address counts as no answer", async () => {
  driver = new Sdcp3Driver({
    host: "127.0.0.1",
    port: printer.port,
    mainboardId: "expected-board",
    timing: FAST,
  });
  driver.start();
  await until(() => printer.connections >= 3);
  expect(driver.snapshot).toMatchObject({
    state: "offline",
    mainboardId: "expected-board",
    name: null,
    lastUpdated: null,
  });
});

test("a stopped driver does not come back", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  driver.stop();
  expect(driver.snapshot.state).toBe("offline");
  await sleep(200);
  expect(printer.connections).toBe(1);
});

test("a driver stopped while connecting does not come back", async () => {
  driver.start();
  driver.stop();
  await sleep(200);
  expect(printer.openConnections).toBe(0);
  expect(states).toEqual(["offline"]);
});

test("a driver stopped by a listener when it goes offline does not come back", async () => {
  driver.start();
  await until((s) => s.state === "idle");
  driver.onUpdate(({ state }) => {
    if (state === "offline") driver.stop();
  });
  printer.goSilent();
  await until((s) => s.state === "offline");
  await sleep(300);
  expect(printer.connections).toBe(1);
});
describe("waiting between attempts", () => {
  test("doubles up to a limit", () => {
    const timing = { retryMinMs: 1_000, retryMaxMs: 30_000 };
    const waits = [0, 1, 2, 3, 4, 5, 6, 5_000].map((failures) =>
      retryDelay(failures, timing),
    );
    expect(waits).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ]);
  });

  test("grows while a printer accepts connections but never answers", async () => {
    driver = connect({ ...FAST, silenceLimitMs: 30, retryMaxMs: 10_000 });
    printer.answering = false;
    const started = Date.now();
    driver.start();
    await until(() => printer.connections >= 6);
    // The waits are 20, 40, 80, 160 and 320 ms. At a fixed 20 ms, all of this
    // would take about 250 ms. A slow computer can only make it take longer.
    expect(Date.now() - started).toBeGreaterThan(600);
  });

  test("starts again from the shortest wait after a valid status", async () => {
    driver = connect({
      ...FAST,
      statusEveryMs: 20,
      silenceLimitMs: 100,
      retryMaxMs: 10_000,
    });
    printer.answering = false;
    driver.start();
    // Six are lost, so without a reset the next wait would be 1,280 ms.
    await until(() => printer.connections >= 7);
    printer.answering = true;
    await until((s) => s.state === "idle");

    printer.goSilent();
    await until((s) => s.state === "offline");
    const lostAt = Date.now();
    await until((s) => s.state === "idle");
    expect(Date.now() - lostAt).toBeLessThan(1_000);
  });
});

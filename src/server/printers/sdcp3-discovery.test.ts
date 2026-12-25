import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { SimulatedPrinter } from "../../simulator/simulated-printer.ts";
import { sdcp3Protocol } from "./sdcp3.ts";
import {
  broadcastRoutes,
  parseReply,
  searchPrinters,
} from "./sdcp3-discovery.ts";

// Every test here stays on this computer. None may broadcast.
const LOCAL = "127.0.0.1";
/** Reserved for examples, so no adapter has it and sending from it fails. */
const NO_ADAPTER = "192.0.2.1";

let printer: SimulatedPrinter;

beforeEach(async () => {
  printer = new SimulatedPrinter({ mainboardId: "test-board" });
  await printer.start();
});

afterEach(() => printer.stop());

const found = {
  address: LOCAL,
  mainboardId: "test-board",
  name: "Simulated printer",
  model: "Saturn 4 Ultra 16K",
};

describe("routes", () => {
  test("every network adapter sends to all addresses and to its own network", () => {
    const adapter = (address: string, netmask: string, internal = false) => ({
      address,
      netmask,
      internal,
      family: "IPv4" as const,
      mac: "00:00:00:00:00:00",
      cidr: null,
    });
    const routes = broadcastRoutes({
      loopback: [adapter(LOCAL, "255.0.0.0", true)],
      wired: [
        adapter("10.1.2.3", "255.255.255.0"),
        { ...adapter("fe80::1", "ffff::"), family: "IPv6", scopeid: 1 },
      ],
      vpn: [adapter("172.16.5.4", "255.255.240.0")],
    });
    expect(routes).toEqual([
      { from: "10.1.2.3", to: "255.255.255.255" },
      { from: "10.1.2.3", to: "10.1.2.255" },
      { from: "172.16.5.4", to: "255.255.255.255" },
      { from: "172.16.5.4", to: "172.16.15.255" },
    ]);
  });
});

describe("search", () => {
  test("asks again when a request gets no reply", async () => {
    printer.ignoreDiscovery = 2;
    const result = await searchPrinters({
      routes: [{ to: LOCAL }],
      port: printer.discoveryPort,
      waitMs: 500,
    });
    expect(result).toEqual([found]);
    expect(printer.discoveryRequests).toHaveLength(4);
  });

  test("uses every route, and lists a printer once", async () => {
    const result = await searchPrinters({
      routes: [
        { from: LOCAL, to: LOCAL },
        { from: LOCAL, to: LOCAL },
      ],
      port: printer.discoveryPort,
      waitMs: 300,
    });
    expect(result).toEqual([found]);
    expect(new Set(printer.discoveryRequests).size).toBe(2);
  });

  test("one adapter that can't send doesn't stop the others", async () => {
    const options = { port: printer.discoveryPort, waitMs: 300 };
    const broken = { from: NO_ADAPTER, to: LOCAL };
    const result = await searchPrinters({
      ...options,
      routes: [broken, { from: LOCAL, to: LOCAL }],
    });
    expect(result).toEqual([found]);
    await expect(
      searchPrinters({ ...options, routes: [broken] }),
    ).rejects.toThrow();
  });

  test("a computer without a network is an error, not an empty result", async () => {
    await expect(searchPrinters({ routes: [] })).rejects.toThrow("network");
  });

  test("ends early when it is cancelled", async () => {
    const started = Date.now();
    const result = await searchPrinters({
      routes: [{ to: LOCAL }],
      port: printer.discoveryPort,
      waitMs: 10_000,
      signal: AbortSignal.timeout(200),
    });
    expect(result).toEqual([found]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("identify", () => {
  const protocol = () =>
    sdcp3Protocol({
      port: printer.port,
      discoveryPort: printer.discoveryPort,
      waitMs: 1_000,
    });

  test("works by discovery when the connection doesn't answer", async () => {
    printer.answering = false;
    expect(await protocol().identify(LOCAL)).toEqual(found);
  });

  test("works by connection when discovery finds nothing", async () => {
    printer.ignoreDiscovery = Number.POSITIVE_INFINITY;
    expect(await protocol().identify(LOCAL)).toEqual(found);
    expect(new Set(printer.commands)).toEqual(new Set([0, 1]));
  });

  test("doesn't wait for a name that the printer doesn't have", async () => {
    await printer.stop();
    printer = new SimulatedPrinter({ mainboardId: "test-board", name: "" });
    printer.ignoreDiscovery = Number.POSITIVE_INFINITY;
    await printer.start();
    const { port, discoveryPort } = printer;
    const started = Date.now();
    const result = await sdcp3Protocol({
      port,
      discoveryPort,
      waitMs: 10_000,
    }).identify(LOCAL);
    expect(result).toEqual({ ...found, name: null });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  test("is null when nothing answers", async () => {
    printer.answering = false;
    printer.ignoreDiscovery = Number.POSITIVE_INFINITY;
    expect(await protocol().identify(LOCAL)).toBeNull();
  });
});

test.each([
  "",
  "{",
  "null",
  "7",
  "{}",
  '{"Data":null}',
  '{"Data":{"MainboardID":5}}',
])("the reply %j is ignored", (text) => {
  expect(parseReply(text, LOCAL)).toBeNull();
});

test("the address is where the reply came from, not what it claims", () => {
  const text = '{"Data":{"MainboardID":"a","MainboardIP":"10.9.9.9"}}';
  expect(parseReply(text, "10.0.0.1")).toEqual({
    address: "10.0.0.1",
    mainboardId: "a",
    name: null,
    model: null,
  });
});

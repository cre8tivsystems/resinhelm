import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import { SimulatedNetwork } from "../../simulator/simulated-network.ts";
import { PrinterRegistry } from "./printer-registry.ts";
import { sdcp3Protocol } from "./sdcp3.ts";

const A = "10.0.0.1";
const B = "10.0.0.2";
let folder: string;
let registry: PrinterRegistry;
let network: SimulatedNetwork;

function open(relocateEveryMs?: number): PrinterRegistry {
  registry = new PrinterRegistry({
    dataFolder: folder,
    protocol: network,
    relocateEveryMs,
  });
  registry.start();
  return registry;
}

function states(): string[] {
  return registry.list().map(({ snapshot }) => snapshot.state);
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${states()}`);
    await sleep(5);
  }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  network = new SimulatedNetwork();
  open();
});

afterEach(async () => {
  registry.stop();
  await network.stop();
  rmSync(folder, { recursive: true });
});

describe("adding", () => {
  test("a printer is added by address, and connects", async () => {
    await network.add(A, "board-a");
    const { printer, created } = await registry.add(A);
    expect(created).toBe(true);
    expect(printer).toMatchObject({ name: "board-a", address: A });
    // The mainboard ID stays out of web addresses and logs.
    expect(printer.id).not.toContain("board-a");
    await until(() => states()[0] === "idle");
  });

  test.each(["192.0.2.1", "127.0.0.1", "localhost", ""])(
    "the address %j is refused without contacting it",
    async (address) => {
      await network.add(address, "board-a");
      await expect(registry.add(address)).rejects.toMatchObject({
        code: "address_not_allowed",
      });
      expect(registry.list()).toEqual([]);
    },
  );

  test("a refused address gets no traffic from the real protocol", async () => {
    const simulated = await network.add(A, "board-a");
    registry.stop();
    const { port, discoveryPort } = simulated;
    registry = new PrinterRegistry({
      dataFolder: folder,
      protocol: sdcp3Protocol({ port, discoveryPort, waitMs: 200 }),
    });
    registry.start();
    await expect(registry.add("127.0.0.1")).rejects.toMatchObject({
      code: "address_not_allowed",
    });
    await sleep(100);
    expect(simulated.connections).toBe(0);
    expect(simulated.discoveryRequests).toEqual([]);
  });

  test("nothing is saved when no printer answers", async () => {
    await expect(registry.add(A)).rejects.toMatchObject({
      code: "no_printer_found",
    });
    expect(registry.list()).toEqual([]);
    expect(existsSync(join(folder, "printers.json"))).toBe(false);
  });

  test("the same printer twice is not a duplicate, even at the same time", async () => {
    await network.add(A, "board-a");
    const results = await Promise.all([registry.add(A), registry.add(A)]);
    const again = await registry.add(A);
    expect(results.map(({ created }) => created).sort()).toEqual([false, true]);
    expect(again.created).toBe(false);
    expect(registry.list()).toHaveLength(1);
  });

  test("one printer added at two addresses at the same time is saved once", async () => {
    const simulated = await network.add(A, "board-a");
    network.printers.set(B, simulated);
    await Promise.all([registry.add(A), registry.add(B), registry.discover()]);
    expect(registry.list()).toHaveLength(1);
  });

  test("a saved printer added at its new address moves there", async () => {
    const printer = await network.add(A, "board-a");
    const first = await registry.add(A);
    registry.rename(first.printer.id, "Left");
    network.printers = new Map([[B, printer]]);
    const second = await registry.add(B);
    expect(second).toMatchObject({
      created: false,
      printer: { id: first.printer.id, name: "Left", address: B },
    });
    expect(registry.list()).toHaveLength(1);
  });
});

describe("renaming and removing", () => {
  test("a new name is trimmed and kept", async () => {
    await network.add(A, "board-a");
    const { printer } = await registry.add(A);
    expect(registry.rename(printer.id, "  Left  ").name).toBe("Left");
    expect(registry.list()[0]?.name).toBe("Left");
    const longest = "x".repeat(100);
    expect(registry.rename(printer.id, longest).name).toBe(longest);
    registry.rename(printer.id, "Left");
    for (const name of ["", "  ", "x".repeat(101)]) {
      expect(() => registry.rename(printer.id, name)).toThrow("Enter a name");
    }
    expect(registry.list()[0]?.name).toBe("Left");
  });

  test("a removed printer is disconnected, and stays gone", async () => {
    const simulated = await network.add(A, "board-a");
    await network.add(B, "board-b");
    const { printer } = await registry.add(A);
    await registry.add(B);
    await until(() => states().every((state) => state === "idle"));

    registry.remove(printer.id);
    await until(() => simulated.openConnections === 0);
    await registry.discover();
    registry.stop();
    open();
    expect(registry.list().map(({ name }) => name)).toEqual(["board-b"]);
  });

  test("an unknown printer is refused", () => {
    expect(() => registry.rename("nope", "Name")).toThrow("not saved");
    expect(() => registry.remove("nope")).toThrow("not saved");
  });
});

describe("the saved file", () => {
  test("printers survive a restart, in one folder", async () => {
    await network.add(A, "board-a");
    const { printer } = await registry.add(A);
    registry.rename(printer.id, "Left");
    registry.stop();
    expect(readdirSync(folder)).toEqual(["printers.json"]);

    open();
    expect(registry.list()).toMatchObject([
      { id: printer.id, name: "Left", address: A },
    ]);
    await until(() => states()[0] === "idle");
  });

  test.each([
    "{",
    "{}",
    '{"version":2,"printers":[]}',
    '{"version":1,"printers":[{}]}',
  ])("a damaged file (%s) is reported and left alone", (text) => {
    registry.stop();
    const file = join(folder, "printers.json");
    writeFileSync(file, text);
    expect(() => open()).toThrow("Can't read the saved printers");
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  test("a draft left by a crash is ignored and replaced", async () => {
    await network.add(A, "board-a");
    const { printer } = await registry.add(A);
    registry.stop();
    writeFileSync(join(folder, "printers.json.tmp"), '{"version":1,"pri');
    open();
    expect(registry.list()).toHaveLength(1);
    registry.rename(printer.id, "Left");
    expect(readdirSync(folder)).toEqual(["printers.json"]);
  });

  test("an address that is not allowed is not contacted", async () => {
    await network.add(A, "board-a");
    await registry.add(A);
    registry.stop();
    const file = join(folder, "printers.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(A, "192.0.2.1"));
    const simulated = await network.add("192.0.2.1", "board-a");
    open();
    await sleep(100);
    expect(states()).toEqual(["offline"]);
    expect(simulated.connections).toBe(0);
  });
});

describe("discovery", () => {
  test("shows which printers are already saved", async () => {
    await network.add(A, "board-a");
    await network.add(B, "board-b");
    await network.add("192.0.2.1", "outside");
    const { printer } = await registry.add(A);
    expect(await registry.discover()).toEqual([
      { address: A, name: "board-a", model: "Test model", savedId: printer.id },
      { address: B, name: "board-b", model: "Test model", savedId: null },
    ]);
    // Finding a printer does not add it.
    expect(registry.list()).toHaveLength(1);
  });

  test("an online printer stays at its address", async () => {
    const simulated = await network.add(A, "board-a");
    await registry.add(A);
    await until(() => states()[0] === "idle");
    network.printers = new Map([[B, simulated]]);
    await registry.discover();
    expect(registry.list()[0]?.address).toBe(A);
  });

  test("printers that swapped addresses are found again by themselves", async () => {
    const a = await network.add(A, "board-a");
    const b = await network.add(B, "board-b");
    await registry.add(A);
    await registry.add(B);
    registry.stop();
    network.printers = new Map([
      [A, b],
      [B, a],
    ]);
    open(100);
    await until(() => states().every((state) => state === "idle"));
    expect(registry.list()).toMatchObject([
      { name: "board-a", address: B, snapshot: { mainboardId: "board-a" } },
      { name: "board-b", address: A, snapshot: { mainboardId: "board-b" } },
    ]);
    registry.stop();
    open();
    expect(registry.list().map(({ address }) => address)).toEqual([B, A]);
  });
});

test("an offline printer is searched for, but not after a stop", async () => {
  const simulated = await network.add(A, "board-a");
  await registry.add(A);
  registry.stop();
  await simulated.stop();
  open(30);
  await until(() => network.searches >= 2);
  registry.stop();
  const before = network.searches;
  await sleep(200);
  expect(network.searches).toBe(before);
});

test("a stopped registry changes nothing", async () => {
  await network.add(A, "board-a");
  const { printer } = await registry.add(A);
  registry.stop();
  expect(() => registry.rename(printer.id, "Left")).toThrow("stopping");
  expect(() => registry.remove(printer.id)).toThrow("stopping");
  expect(registry.list()).toMatchObject([{ name: "board-a" }]);
});

test("a printer found while the service stops is not added", async () => {
  await network.add(A, "board-a");
  const adding = registry.add(A);
  registry.stop();
  await expect(adding).rejects.toMatchObject({ code: "not_running" });
  expect(existsSync(join(folder, "printers.json"))).toBe(false);
});

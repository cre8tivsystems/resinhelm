import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import type { FastifyInstance } from "fastify";
import type { Camera } from "../../shared/api.ts";
import { SIMULATED_FFMPEG } from "../../simulator/simulated-camera.ts";
import { SimulatedNetwork } from "../../simulator/simulated-network.ts";
import type { SimulatedPrinter } from "../../simulator/simulated-printer.ts";
import { Access } from "../access/access.ts";
import { savePassword } from "../access/password.ts";
import { buildApp } from "../app.ts";
import { HOST } from "../config.ts";
import { PrinterRegistry } from "../printers/printer-registry.ts";
import { DEFAULT_TIMING, Camera as OneCamera } from "./camera.ts";
import { Cameras } from "./cameras.ts";
import { PictureReader } from "./ffmpeg.ts";

// Each stream is a real process, which takes a moment to start.
jest.setTimeout(30_000);

const A = "10.0.0.1";
const B = "10.0.0.2";
const PRINTING = { machine: 1, print: 3, totalLayers: 9 };

let folder: string;
let network: SimulatedNetwork;
let printer: SimulatedPrinter;
let registry: PrinterRegistry;
let cameras: Cameras;
let app: FastifyInstance;
let url: string;
let id: string;
let messages: string[];
let open: AbortController[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  network = new SimulatedNetwork();
  printer = await network.add(A, "board");
  registry = new PrinterRegistry({
    dataFolder: folder,
    protocol: network,
    relocateEveryMs: 200,
  });
  registry.start();
  id = (await registry.add(A)).printer.id;
  messages = [];
  open = [];
  await serve(SIMULATED_FFMPEG);
  await until(() => cameras.view(id)?.blocked === null);
});

async function serve(command: string[]): Promise<void> {
  cameras = new Cameras({
    registry,
    command,
    timing: { settleMs: 300, quietMs: 400, stopMs: 1_500 },
    log: (message) => messages.push(message),
  });
  app = buildApp({ registry, cameras, access: new Access(folder) });
  url = await app.listen({ host: HOST, port: 0 });
}

afterEach(async () => {
  for (const viewer of open) viewer.abort();
  await app.close();
  registry.stop();
  await network.stop();
  rmSync(folder, { recursive: true });
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("It never happened");
    await sleep(10);
  }
}

interface Viewer {
  status: number;
  body: string;
  pictures: number;
  ended: boolean;
  leave: () => void;
}

/** Watches the camera, as a browser would. */
async function watch(headers: Record<string, string> = {}): Promise<Viewer> {
  const abort = new AbortController();
  open.push(abort);
  const response = await fetch(`${url}/api/v1/printers/${id}/camera`, {
    headers,
    signal: abort.signal,
  });
  const viewer: Viewer = {
    status: response.status,
    body: "",
    pictures: 0,
    ended: false,
    leave: () => abort.abort(),
  };
  if (response.status !== 200) {
    viewer.body = await response.text();
    return viewer;
  }
  const reader = new PictureReader((jpeg) => {
    // Every JPEG starts and ends like this.
    expect(jpeg.subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(jpeg.subarray(-2).toString("hex")).toBe("ffd9");
    viewer.pictures++;
  });
  void (async () => {
    try {
      for await (const part of response.body ?? []) {
        reader.add(Buffer.from(part));
      }
    } catch {
      // It left, or was cut off.
    }
    viewer.ended = true;
  })();
  return viewer;
}

const view = (): Camera => cameras.view(id) as Camera;

describe("sharing", () => {
  test("two viewers share one stream, which closes after the last", async () => {
    expect(view()).toEqual({
      state: "off",
      blocked: null,
      streams: { used: 0, limit: 2, others: 0 },
    });
    const [first, second] = await Promise.all([watch(), watch()]);
    await until(() => first.pictures > 3 && second.pictures > 3);
    expect(printer.camera.used).toBe(1);
    expect(view().state).toBe("live");

    first.leave();
    const seen = second.pictures;
    await until(() => second.pictures > seen + 3);
    expect(printer.camera.used).toBe(1);

    second.leave();
    await until(() => printer.camera.used === 0 && view().state === "off");
    expect(printer.camera.opened).toBe(1);
    expect(messages).toEqual([]);
  });

  test("a viewer that returns while it closes gets a new stream", async () => {
    const first = await watch();
    await until(() => first.pictures > 0);
    first.leave();
    await until(() => view().state === "closing");
    const second = await watch();
    await until(() => second.pictures > 3 && view().state === "live");
    expect(printer.camera.opened).toBe(2);
    expect(printer.camera.used).toBe(1);
  });

  test("a viewer that left before it was added isn't counted", async () => {
    const server = createServer((_request, response) => {
      response.on("close", () => {
        cameras.show(id, response);
        server.close();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
    const { port } = server.address() as AddressInfo;
    const abort = new AbortController();
    const request = fetch(`http://${HOST}:${port}`, { signal: abort.signal });
    server.once("request", () => abort.abort());
    await expect(request).rejects.toThrow();
    await until(() => !server.listening);
    expect(view().state).toBe("off");
    expect(printer.camera.opened).toBe(0);
  });

  test("a viewer that reads nothing doesn't stop the others", async () => {
    const { default: http } = await import("node:http");
    const stuck = http.get(`${url}/api/v1/printers/${id}/camera`, (answer) =>
      answer.pause(),
    );
    stuck.on("error", () => {});
    const other = await watch();
    await until(() => other.pictures > 40);
    stuck.destroy();
  });
});

describe("slots", () => {
  test("stay free when the service stops", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    await app.close();
    expect(printer.camera.used).toBe(0);
    await until(() => viewer.ended);
  });

  test("stay free when the printer is removed", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    registry.remove(id);
    await until(() => printer.camera.used === 0 && viewer.ended);
    expect(cameras.view(id)).toBeNull();
  });

  test("stay free when the printer reports no camera any more", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    printer.hasCamera = false;
    printer.sendAttributes();
    await until(() => printer.camera.used === 0 && viewer.ended);
    expect(cameras.view(id)).toBeNull();
    expect((await watch()).status).toBe(404);
  });

  test("a second call to stop waits for the same end", async () => {
    const snapshot = registry.list()[0]?.snapshot;
    if (snapshot === undefined) throw new Error("There is no printer");
    const camera = new OneCamera(
      {
        command: SIMULATED_FFMPEG,
        ports: null,
        timing: DEFAULT_TIMING,
        refresh: () => {},
        onChange: () => {},
        log: () => {},
      },
      snapshot,
    );
    const server = createServer((_request, response) => camera.add(response));
    await new Promise<void>((done) => server.listen(0, HOST, done));
    url = `http://${HOST}:${(server.address() as AddressInfo).port}`;
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    await Promise.all([camera.stop(), camera.stop()]);
    expect(printer.camera.used).toBe(0);
    server.close();
  });

  test("a network problem keeps the same stream", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    printer.camera.silent = true;
    printer.answering = false;
    printer.goSilent();
    await until(() => view().state === "waiting");
    await until(() => registry.list()[0]?.snapshot.state === "offline");
    printer.answering = true;
    printer.camera.silent = false;
    const seen = viewer.pictures;
    await until(() => viewer.pictures > seen && view().state === "live");
    expect(printer.camera.opened).toBe(1);
  });

  test("after a power cycle there is a new stream for the same viewer", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    await printer.stop();
    await until(() => view().state === "waiting");
    await printer.start();
    const seen = viewer.pictures;
    await until(() => viewer.pictures > seen + 3);
    expect(printer.camera.opened).toBe(2);
    expect(printer.camera.used).toBe(1);
    await sleep(500);
    expect(view().streams.others).toBe(0);
  });

  test("a stop during a network problem doesn't wait forever", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    printer.camera.silent = true;
    await app.close();
    expect(messages.join()).toContain("Its slot may stay in use");
  });
});

describe("a stream that fails", () => {
  // Ends itself by force after some pictures, which leaves its slot in use.
  const CRASHING = [
    process.execPath,
    "--disable-warning=ExperimentalWarning",
    "--import",
    "data:text/javascript,setTimeout(() => process.kill(process.pid, 'SIGKILL'), 1500)",
    ...SIMULATED_FFMPEG.slice(2),
  ];

  test("isn't opened again by itself, and its slot is reported", async () => {
    await app.close();
    await serve(CRASHING);
    const viewer = await watch();
    await until(() => viewer.ended);
    expect(viewer.pictures).toBeGreaterThan(0);
    expect(view().blocked).toBe("checking");
    expect((await watch()).status).toBe(409);
    await until(() => view().streams.others === 1);
    // One slot is left, so the user may choose to use it.
    expect(view()).toMatchObject({ state: "off", blocked: null });
    expect(printer.camera.opened).toBe(1);
    expect(messages.join()).toContain("The camera stopped");
  });

  test("without ffmpeg, the reason is shown", async () => {
    await app.close();
    await serve(["resinhelm-no-such-program"]);
    await cameras.check();
    expect(view().blocked).toBe("ffmpeg_missing");
    const { status, body } = await watch();
    expect(status).toBe(409);
    expect(JSON.parse(body)).toMatchObject({
      code: "camera_not_available",
      message: expect.stringContaining("Install ffmpeg"),
    });
  });

  test("without ffmpeg and without a check, the viewer isn't kept", async () => {
    await app.close();
    await serve(["resinhelm-no-such-program"]);
    const viewer = await watch();
    await until(() => viewer.ended);
    expect(view().blocked).toBe("ffmpeg_missing");
  });
});

describe("it isn't opened", () => {
  test.each([
    ["checking the file", { ...PRINTING, print: 10, layer: 0 }],
    ["preparing", { ...PRINTING, print: 1, layer: 0 }],
    ["preheating", { ...PRINTING, print: 1, layer: 0, tank: 20 }],
    ["at layer 2", { ...PRINTING, layer: 2 }],
    ["paused at layer 1", { ...PRINTING, print: 6, layer: 1 }],
  ])("while %s", async (_name, status) => {
    printer.set(status);
    await until(() => view().blocked === "first_layers");
    expect((await watch()).status).toBe(409);
    printer.set({ ...PRINTING, layer: 3 });
    await until(() => view().blocked === null);
    expect(printer.camera.opened).toBe(0);
  });

  test("but one that is open stays open when a print starts", async () => {
    const viewer = await watch();
    await until(() => viewer.pictures > 0);
    printer.set({ ...PRINTING, layer: 0 });
    await until(() => registry.list()[0]?.snapshot.state === "printing");
    const second = await watch();
    await until(() => second.pictures > 3);
    expect(printer.camera.opened).toBe(1);
  });

  test("when all slots are used by others", async () => {
    printer.camera.used = 2;
    await until(() => view().blocked === "streams_in_use");
    expect(view().streams).toEqual({ used: 2, limit: 2, others: 2 });
    const { status, body } = await watch();
    expect(status).toBe(409);
    expect(body).toContain("switch the printer off and on");
    expect(printer.camera.opened).toBe(0);
  });

  test("when the printer is offline", async () => {
    await printer.stop();
    await until(() => view().blocked === "printer_not_ready");
    expect((await watch()).status).toBe(409);
  });

  test("for a printer that isn't saved", async () => {
    id = "nope";
    expect((await watch()).status).toBe(404);
  });
});

test("a printer that moves gets a stream at its new address", async () => {
  const viewer = await watch();
  await until(() => viewer.pictures > 0);
  network.printers = new Map([[B, printer]]);
  await registry.add(B);
  await until(() => viewer.ended && printer.camera.used === 0);
  await until(() => cameras.view(id)?.blocked === null);
  const again = await watch();
  await until(() => again.pictures > 0);
});

test("a login is needed, and the stream ends with it", async () => {
  await app.close();
  const password = "correct horse battery";
  await savePassword(folder, password);
  await serve(SIMULATED_FFMPEG);
  expect((await watch()).status).toBe(401);
  expect(printer.camera.opened).toBe(0);
  const login = await fetch(`${url}/api/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const viewer = await watch({ cookie });
  await until(() => viewer.pictures > 0);
  await fetch(`${url}/api/v1/session`, {
    method: "DELETE",
    headers: { cookie },
  });
  await until(() => viewer.ended && printer.camera.used === 0);
});

test("pictures are found however the output is cut", () => {
  const part = (text: string) =>
    `--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: ${text.length}\r\n\r\n${text}\r\n`;
  const output = Buffer.from(part("one") + part("\r\n\r\n") + part("three"));
  for (const size of [1, 7, 50, output.length]) {
    const found: string[] = [];
    const reader = new PictureReader((jpeg) => found.push(String(jpeg)));
    for (let at = 0; at < output.length; at += size) {
      reader.add(output.subarray(at, at + size));
    }
    expect(found).toEqual(["one", "\r\n\r\n", "three"]);
  }
});

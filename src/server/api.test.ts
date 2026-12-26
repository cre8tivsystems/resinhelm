import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import type { FastifyInstance, RouteOptions } from "fastify";
import type { TSchema } from "typebox";
import Value from "typebox/value";
import { type Printer, PrinterList } from "../shared/api.ts";
import { SimulatedPrinter } from "../simulator/simulated-printer.ts";
import { Access } from "./access/access.ts";
import { buildApp } from "./app.ts";
import { Cameras } from "./camera/cameras.ts";
import { HOST } from "./config.ts";
import { buildOpenApi, openApiText } from "./openapi.ts";
import { PrinterRegistry } from "./printers/printer-registry.ts";
import { sdcp3Protocol } from "./printers/sdcp3.ts";

let folder: string;
let printer: SimulatedPrinter;
let registry: PrinterRegistry;
let app: FastifyInstance;
let routes: RouteOptions[];
let url: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  printer = new SimulatedPrinter({ mainboardId: "secret-board" });
  await printer.start();
  registry = new PrinterRegistry({
    dataFolder: folder,
    isAllowed: (address) => address === HOST,
    protocol: sdcp3Protocol({
      routes: [{ from: HOST, to: HOST }],
      port: printer.port,
      discoveryPort: printer.discoveryPort,
      waitMs: 300,
      timing: { statusEveryMs: 50, retryMinMs: 20, retryMaxMs: 100 },
    }),
  });
  registry.start();
  routes = [];
  const access = new Access(folder);
  app = buildApp({
    registry,
    cameras: new Cameras({ registry }),
    access,
    onRoute: (route) => routes.push(route),
  });
  url = await app.listen({ host: HOST, port: 0 });
});

afterEach(async () => {
  await app.close();
  registry.stop();
  await printer.stop();
  rmSync(folder, { recursive: true });
});

/** Sends a request, and checks that the answer is one the API describes. */
async function call(method: string, path: string, body?: unknown) {
  const response = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const json = text === "" ? null : JSON.parse(text);

  const route = routes.find(
    (each) =>
      each.method === method &&
      new RegExp(`^${each.url.replace(/:\w+/g, "[^/]+")}$`).test(
        `/api/v1${path}`,
      ),
  );
  const schemas = route?.schema?.response as Record<string, TSchema>;
  const schema = schemas[response.status] ?? schemas["4xx"];
  if (schema === undefined) {
    throw new Error(`${method} ${path}: ${response.status} is not described`);
  }
  expect([...Value.Errors(schema, json)]).toEqual([]);
  return { status: response.status, body: json };
}

async function until(check: (printer: Printer) => boolean): Promise<Printer> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { body } = await call("GET", "/printers");
    const first = body.printers[0];
    if (first !== undefined && check(first)) return first;
    if (Date.now() > deadline) throw new Error("Timed out");
    await sleep(10);
  }
}

test("docs/openapi.json is up to date. If not, run: npm run openapi", async () => {
  const file = new URL("../../docs/openapi.json", import.meta.url);
  expect(readFileSync(file, "utf8")).toBe(await openApiText());
});

test("the OpenAPI file says what clients need", async () => {
  // Written by hand, so that a fault in the generator shows.
  expect(await buildOpenApi()).toMatchObject({
    paths: {
      "/api/v1/printers/{id}": {
        patch: {
          parameters: [{ name: "id", in: "path", required: true }],
          requestBody: {
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RenamePrinter" },
              },
            },
          },
        },
        delete: { responses: { 204: { description: "Removed" } } },
      },
      "/api/v1/events": {
        get: { responses: { 200: { content: { "text/event-stream": {} } } } },
      },
    },
    components: {
      schemas: {
        RenamePrinter: {
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 100 },
          },
        },
      },
    },
  });
});

test("health answers ok", async () => {
  expect(await call("GET", "/health")).toEqual({
    status: 200,
    body: { status: "ok" },
  });
});

describe("printers", () => {
  test("are found, added, renamed and removed", async () => {
    const before = await call("POST", "/discovery");
    expect(before.body.printers).toEqual([
      {
        address: HOST,
        name: "Simulated printer",
        model: "Saturn 4 Ultra 16K",
        printerId: null,
      },
    ]);

    const added = await call("POST", "/printers", { address: HOST });
    expect(added.status).toBe(201);
    const { id } = added.body;
    const again = await call("POST", "/printers", { address: HOST });
    expect(again).toMatchObject({ status: 200, body: { id } });
    const after = await call("POST", "/discovery");
    expect(after.body.printers[0].printerId).toBe(id);

    const renamed = await call("PATCH", `/printers/${id}`, { name: "Left" });
    expect(renamed).toMatchObject({ status: 200, body: { id, name: "Left" } });
    expect((await call("GET", "/printers")).body.printers).toHaveLength(1);

    const removed = await call("DELETE", `/printers/${id}`);
    expect(removed).toEqual({ status: 204, body: null });
    expect((await call("GET", "/printers")).body).toEqual({ printers: [] });
  });

  test("show their job, with an estimate and the release film use", async () => {
    await call("POST", "/printers", { address: HOST });
    printer.set({
      machine: 1,
      print: 3,
      layer: 5,
      totalLayers: 10,
      elapsedMs: 1_000,
      estimatedMs: 5_000,
      fileName: "example.goo",
    });
    const shown = await until(({ state }) => state === "printing");
    expect(shown).toMatchObject({
      online: true,
      job: {
        fileName: "example.goo",
        layer: 5,
        totalLayers: 10,
        progress: 0.5,
        estimatedRemainingMs: 4_000,
      },
      releaseFilm: { used: 20_372, limit: 60_000 },
      diagnostics: { machineStatus: [1], printStatus: 3 },
    });
    // The mainboard ID identifies the printer, and nobody else needs it.
    expect(JSON.stringify(shown)).not.toContain("secret-board");
  });

  test("keep their last values and update time while offline", async () => {
    await call("POST", "/printers", { address: HOST });
    await until(({ online }) => online);
    const stoppedAt = Date.now();
    await printer.stop();
    const shown = await until(({ online }) => !online);
    expect(shown).toMatchObject({
      state: "offline",
      model: "Saturn 4 Ultra 16K",
    });
    const updated = Date.parse(shown.lastUpdated ?? "");
    expect(updated).toBeGreaterThan(stoppedAt - 5_000);
    expect(updated).toBeLessThanOrEqual(Date.now());
  });

  test("a code we don't know is only in the diagnostics", async () => {
    await call("POST", "/printers", { address: HOST });
    printer.set({ machine: 77 });
    const shown = await until(({ state }) => state === "unknown");
    expect(shown.diagnostics).toMatchObject({ machineStatus: [77] });
  });
});

describe("refused requests", () => {
  test.each([
    ["POST", "/printers", { address: "192.0.2.1" }, 400, "address_not_allowed"],
    ["POST", "/printers", {}, 400, "invalid_request"],
    ["POST", "/printers", { address: 5 }, 400, "invalid_request"],
    ["PATCH", "/printers/nope", { name: "Left" }, 404, "unknown_printer"],
    ["PATCH", "/printers/nope", { name: 5 }, 400, "invalid_request"],
    ["DELETE", "/printers/nope", undefined, 404, "unknown_printer"],
  ])("%s %s %j gives %d %s", async (method, path, body, status, code) => {
    expect(await call(method, path, body)).toMatchObject({
      status,
      body: { code },
    });
  });

  test("an empty name, and an address where nothing answers", async () => {
    const { body } = await call("POST", "/printers", { address: HOST });
    expect(
      await call("PATCH", `/printers/${body.id}`, { name: " " }),
    ).toMatchObject({ status: 400, body: { code: "invalid_name" } });
    await printer.stop();
    expect(await call("POST", "/printers", { address: HOST })).toMatchObject({
      status: 422,
      body: { code: "no_printer_found" },
    });
  });

  test("a body that is too large, or not JSON, keeps its own status", async () => {
    // Only announces the size. The service answers without reading the body, so
    // sending one may end in a reset connection before the answer is read.
    const large = request(`${url}/api/v1/printers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": 2 * 1024 * 1024,
      },
    });
    large.flushHeaders();
    const [answer] = (await once(large, "response")) as [IncomingMessage];
    expect(answer.statusCode).toBe(413);
    expect(await json(answer)).toMatchObject({ code: "invalid_request" });
    large.destroy();

    const response = await fetch(`${url}/api/v1/printers`, {
      method: "POST",
      headers: { "Content-Type": "text/csv" },
      body: "a,b",
    });
    expect(response.status).toBe(415);
  });

  test("an unknown path", async () => {
    const response = await fetch(`${url}/api/v1/nope`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found" });
  });

  test("a fault doesn't show its details", async () => {
    registry.list = () => {
      throw new Error("secret detail");
    };
    const { status, body } = await call("GET", "/printers");
    expect(status).toBe(500);
    expect(body.code).toBe("internal_error");
    expect(body.message).not.toContain("secret");
  });
});

/** Like fetch, but can send any host and origin. */
function statusFor(
  method: string,
  path: string,
  headers: Record<string, string>,
): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    request(`${url}${path}`, { method, headers }, (response) => {
      resolve(response.statusCode);
      response.destroy();
    })
      .on("error", reject)
      .end();
  });
}

test("every route refuses other websites, and changes nothing", async () => {
  const { body } = await call("POST", "/printers", { address: HOST });
  const own = new URL(url).host;
  const checked = routes.map(async ({ method, url: path }) => {
    const target = path.replace(":id", body.id);
    const send = (headers: Record<string, string>) =>
      statusFor(String(method), target, headers);
    expect(await send({ origin: "https://example.com" })).toBe(403);
    expect(
      await send({ host: "example.com", origin: "http://example.com" }),
    ).toBe(403);
  });
  expect(checked.length).toBeGreaterThanOrEqual(7);
  await Promise.all(checked);
  expect(registry.list()).toHaveLength(1);
  expect(
    await statusFor("GET", "/api/v1/printers", { origin: `http://${own}` }),
  ).toBe(200);
});

/** Reads the live updates. */
async function follow() {
  const controller = new AbortController();
  const response = await fetch(`${url}/api/v1/events`, {
    signal: controller.signal,
  });
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  if (response.body === null) throw new Error("No body");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  return {
    leave: () => controller.abort(),
    /** The next event, or null when the service ended the connection. */
    async next(): Promise<Printer[] | null> {
      for (;;) {
        const end = text.indexOf("\n\n");
        if (end >= 0) {
          const event = text.slice(0, end);
          text = text.slice(end + 2);
          const data = /^event: printers\ndata: (.*)$/.exec(event)?.[1];
          if (data === undefined) continue;
          const list: unknown = JSON.parse(data);
          expect([...Value.Errors(PrinterList, list)]).toEqual([]);
          return (list as PrinterList).printers;
        }
        const { value, done } = await reader.read();
        if (done) return null;
        text += value;
      }
    },
  };
}

describe("live updates", () => {
  test("start with the current state, then follow every change", async () => {
    const stream = await follow();
    expect(await stream.next()).toEqual([]);
    await call("POST", "/printers", { address: HOST });
    printer.set({ machine: 1, print: 3 });
    let printers: Printer[] | null;
    do {
      printers = await stream.next();
    } while (printers?.[0]?.state !== "printing");
    stream.leave();
  });

  test("a client that reconnects has what it missed", async () => {
    const { body } = await call("POST", "/printers", { address: HOST });
    const first = await follow();
    expect((await first.next())?.[0]?.name).toBe("Simulated printer");
    first.leave();

    await call("PATCH", `/printers/${body.id}`, { name: "Left" });
    printer.set({ machine: 4 });
    await until(({ state }) => state === "not_ready");

    const second = await follow();
    expect(await second.next()).toMatchObject([
      { name: "Left", state: "not_ready" },
    ]);
    second.leave();
  });

  test("an open connection doesn't keep the service from stopping", async () => {
    const stream = await follow();
    await stream.next();
    const started = Date.now();
    await app.close();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await stream.next()).toBeNull();
  });
});

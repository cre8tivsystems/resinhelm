import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import type { FastifyInstance, InjectOptions, RouteOptions } from "fastify";
import { SimulatedNetwork } from "../../simulator/simulated-network.ts";
import { buildApp } from "../app.ts";
import { PrinterRegistry } from "../printers/printer-registry.ts";
import { Access, SESSION_MS } from "./access.ts";
import { isPassword, loadPassword, savePassword } from "./password.ts";

const PASSWORD = "correct horse battery";
const OPEN = ["GET /api/v1/health", "POST /api/v1/session"];

let folder: string;
let access: Access;
let registry: PrinterRegistry;
let app: FastifyInstance;
let routes: RouteOptions[];

/** Starts the service again, with the same data folder. */
async function start(): Promise<void> {
  await app?.close();
  access = new Access(folder);
  routes = [];
  app = buildApp({ registry, access, onRoute: (route) => routes.push(route) });
  await app.ready();
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  registry = new PrinterRegistry({
    dataFolder: folder,
    protocol: new SimulatedNetwork(),
  });
  registry.start();
  await savePassword(folder, PASSWORD);
  await start();
});

afterEach(async () => {
  jest.useRealTimers();
  await app.close();
  registry.stop();
  rmSync(folder, { recursive: true });
});

type Headers = Record<string, string>;

async function call(
  method: string,
  path: string,
  options: { headers?: Headers; body?: object; from?: string } = {},
) {
  const response = await app.inject({
    method: method as InjectOptions["method"],
    url: `/api/v1${path}`,
    headers: { host: "printers.example", ...options.headers },
    payload: options.body,
    remoteAddress: options.from,
  });
  const body = response.body === "" ? null : response.json();
  return { status: response.statusCode, body, headers: response.headers };
}

const logIn = (password = PASSWORD, from?: string, headers?: Headers) =>
  call("POST", "/session", { body: { password }, from, headers });

/** Logs in, and returns what the browser would send from then on. */
async function session(): Promise<Headers> {
  const { headers } = await logIn();
  return { cookie: String(headers["set-cookie"]).split(";")[0] ?? "" };
}

async function newToken(cookie: Headers, name = "Home Assistant") {
  const { status, body } = await call("POST", "/tokens", {
    headers: cookie,
    body: { name },
  });
  expect(status).toBe(201);
  return {
    id: body.id as string,
    secret: body.token as string,
    headers: { authorization: `Bearer ${body.token}` },
  };
}

describe("password", () => {
  test("is saved only as a salted hash", async () => {
    const text = readFileSync(join(folder, "password.json"), "utf8");
    expect(text).not.toContain(PASSWORD);
    await savePassword(folder, PASSWORD);
    expect(readFileSync(join(folder, "password.json"), "utf8")).not.toBe(text);
    const saved = loadPassword(folder);
    if (saved === null) throw new Error("No password");
    expect(await isPassword(saved, PASSWORD)).toBe(true);
    expect(await isPassword(saved, `${PASSWORD} `)).toBe(false);
    expect(await isPassword(saved, "")).toBe(false);
  });

  test("must be long enough", async () => {
    await expect(savePassword(folder, "x".repeat(11))).rejects.toThrow("12");
    await expect(savePassword(folder, "x".repeat(201))).rejects.toThrow("200");
  });

  test("a damaged file stops the service, rather than opening it", () => {
    writeFileSync(join(folder, "password.json"), "{}");
    expect(() => new Access(folder)).toThrow("Can't read the password");
  });
});

describe("without a login", () => {
  test("only health and login answer", async () => {
    const names = routes.map(({ method, url }) => `${method} ${url}`);
    expect(names).toEqual(expect.arrayContaining(OPEN));
    // Fails when a route is added without thinking about access.
    const open = routes.filter((route) => route.config?.open);
    expect(open.map(({ method, url }) => `${method} ${url}`).sort()).toEqual([
      "GET /api/v1/health",
      "HEAD /api/v1/health",
      "POST /api/v1/session",
    ]);
    for (const { method, url, config } of routes) {
      if (config?.open) continue;
      for (const headers of [
        {},
        { authorization: "Bearer resinhelm_wrong" },
        { authorization: "Basic eDp5" },
        { cookie: "resinhelm_session=wrong; resinhelm_session=" },
      ]) {
        const response = await app.inject({
          method: String(method) as InjectOptions["method"],
          url: url.replace(":id", "x"),
          headers: { host: "printers.example", ...headers },
        });
        expect([method, url, response.statusCode]).toEqual([method, url, 401]);
      }
    }
  });

  test("other spellings of a path don't get around it", async () => {
    for (const url of [
      "/api/v1/%70rinters",
      "/api/v1/printers/",
      "/api/v1//printers",
      "/API/v1/printers",
      "/api/v1/health/../printers",
      "/api/v1/printers?x=/api/v1/health",
    ]) {
      const { statusCode } = await app.inject({ url });
      expect([url, statusCode]).toEqual([url, 401]);
    }
  });
});

describe("login", () => {
  test("opens everything until logout", async () => {
    const response = await logIn();
    expect(response).toMatchObject({
      status: 200,
      body: { loginRequired: true },
    });
    const cookie = String(response.headers["set-cookie"]);
    expect(cookie).toContain("; HttpOnly; SameSite=Strict");
    expect(cookie).not.toContain("Secure");

    const headers = await session();
    expect((await call("GET", "/printers", { headers })).status).toBe(200);
    expect((await call("GET", "/session", { headers })).status).toBe(200);
    const out = await call("DELETE", "/session", { headers });
    expect(out.status).toBe(204);
    expect(out.headers["set-cookie"]).toContain("Max-Age=0");
    expect((await call("GET", "/printers", { headers })).status).toBe(401);
  });

  test("behind an HTTPS proxy, the cookie is for HTTPS only", async () => {
    const { status, headers } = await logIn(PASSWORD, undefined, {
      origin: "https://printers.example",
    });
    expect(status).toBe(200);
    expect(headers["set-cookie"]).toContain("; Secure");
  });

  test("a wrong password is refused, and slowed down per address", async () => {
    const guesses = await Promise.all(
      Array.from({ length: 12 }, () => logIn("wrong", "10.0.0.9")),
    );
    const statuses = guesses.map(({ status }) => status).sort();
    expect(statuses).toEqual([...Array(10).fill(401), 429, 429]);
    expect(guesses[0]?.headers["set-cookie"]).toBeUndefined();
    // Now even the right one has to wait, but only from that address.
    expect(await logIn(PASSWORD, "10.0.0.9")).toMatchObject({
      status: 429,
      body: { code: "too_many_attempts" },
    });
    expect((await logIn(PASSWORD, "10.0.0.8")).status).toBe(200);
  });

  test("works again after a minute, and ends after 14 days", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    for (let i = 0; i < 10; i++) {
      await expect(access.logIn("wrong", "a")).rejects.toThrow("wrong");
    }
    await expect(access.logIn(PASSWORD, "a")).rejects.toThrow("Too many");
    jest.advanceTimersByTime(60_000);
    const secret = await access.logIn(PASSWORD, "a");
    jest.advanceTimersByTime(SESSION_MS - 1);
    expect(access.findSession(secret)).not.toBeNull();
    jest.advanceTimersByTime(1);
    expect(access.findSession(secret)).toBeNull();
  });
});

describe("API tokens", () => {
  test("are shown once, saved as a hash, and survive a restart", async () => {
    const cookie = await session();
    const { id, secret, headers } = await newToken(cookie);
    const listed = await call("GET", "/tokens", { headers: cookie });
    expect(listed.body).toEqual({
      tokens: [{ id, name: "Home Assistant", createdAt: expect.any(String) }],
    });
    for (const file of readdirSync(folder)) {
      const text = readFileSync(join(folder, file), "utf8");
      expect(text).not.toContain(secret);
    }
    await start();
    expect((await call("GET", "/printers", { headers })).status).toBe(200);
    expect((await call("GET", "/printers", { headers: cookie })).status).toBe(
      401,
    );
  });

  test("stop working when revoked, and the others don't", async () => {
    const cookie = await session();
    const first = await newToken(cookie, "First");
    const second = await newToken(cookie, "Second");
    const path = `/tokens/${first.id}`;
    expect((await call("DELETE", path, { headers: cookie })).status).toBe(204);
    expect((await call("GET", "/printers", first)).status).toBe(401);
    expect((await call("GET", "/printers", second)).status).toBe(200);
    expect(await call("DELETE", path, { headers: cookie })).toMatchObject({
      status: 404,
      body: { code: "unknown_token" },
    });
    await start();
    expect((await call("GET", "/printers", first)).status).toBe(401);
  });

  test("can't manage tokens", async () => {
    const { id, headers } = await newToken(await session());
    for (const [method, path, body] of [
      ["GET", "/tokens", undefined],
      ["POST", "/tokens", { name: "Another" }],
      ["DELETE", `/tokens/${id}`, undefined],
    ] as const) {
      expect(await call(method, path, { headers, body })).toMatchObject({
        status: 403,
        body: { code: "password_login_required" },
      });
    }
    expect(access.listTokens()).toHaveLength(1);
  });

  test("need a name", async () => {
    const headers = await session();
    expect(
      await call("POST", "/tokens", { headers, body: { name: " " } }),
    ).toMatchObject({ status: 400, body: { code: "invalid_name" } });
  });
});

test("other websites are refused, even with a login or token", async () => {
  const cookie = await session();
  const token = await newToken(cookie);
  for (const login of [cookie, token.headers]) {
    const headers = { ...login, origin: "https://example.com" };
    for (const { method, url } of routes) {
      const response = await app.inject({
        method: String(method) as InjectOptions["method"],
        url: url.replace(":id", token.id),
        headers: { host: "printers.example", ...headers },
      });
      expect([method, url, response.statusCode]).toEqual([method, url, 403]);
    }
  }
  expect(access.listTokens()).toHaveLength(1);
});

test("live updates end at logout, and when their token is revoked", async () => {
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  const cookie = await session();
  const token = await newToken(cookie);
  const other = await newToken(cookie, "Other");

  const follow = async (headers: Headers) => {
    const response = await fetch(`${url}/api/v1/events`, { headers });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("No body");
    await reader.read();
    return reader;
  };
  const byToken = await follow(token.headers);
  const byOther = await follow(other.headers);
  const byCookie = await follow(cookie);

  const tokenEnd = expect(byToken.read()).rejects.toThrow();
  await call("DELETE", `/tokens/${token.id}`, { headers: cookie });
  await tokenEnd;
  const cookieEnd = expect(byCookie.read()).rejects.toThrow();
  await call("DELETE", "/session", { headers: cookie });
  await cookieEnd;

  // This one goes on, and ends only with the service.
  const next = byOther.read();
  expect(await Promise.race([next, Promise.resolve("open")])).toBe("open");
  await app.close();
  expect((await next).done).toBe(true);
});

test("without a password nobody logs in, and tokens can't be made", async () => {
  rmSync(join(folder, "password.json"));
  await start();
  const headers = { host: "localhost" };
  expect(await call("GET", "/session", { headers })).toMatchObject({
    status: 200,
    body: { loginRequired: false },
  });
  expect((await call("GET", "/printers", { headers })).status).toBe(200);
  for (const [path, body] of [
    ["/session", { password: PASSWORD }],
    ["/tokens", { name: "Any" }],
  ] as const) {
    expect(await call("POST", path, { headers, body })).toMatchObject({
      status: 409,
      body: { code: "no_password_set" },
    });
  }
  // Another website's name, pointed at this computer.
  expect((await call("GET", "/printers")).status).toBe(403);
});

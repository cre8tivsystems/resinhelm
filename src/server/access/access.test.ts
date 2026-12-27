import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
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
import type { FastifyInstance, RouteOptions } from "fastify";
import { SimulatedNetwork } from "../../simulator/simulated-network.ts";
import { buildApp } from "../app.ts";
import { Cameras } from "../camera/cameras.ts";
import { PrinterRegistry } from "../printers/printer-registry.ts";
import { Access, SESSION_MS } from "./access.ts";
import { isPassword, loadPassword, savePassword } from "./password.ts";

// Checking a password is slow on purpose, and more so on a busy computer.
jest.setTimeout(30_000);

const PASSWORD = "correct horse battery";
const OPEN = ["GET /api/v1/health", "POST /api/v1/session"];

let folder: string;
let access: Access;
let registry: PrinterRegistry;
let app: FastifyInstance;
let routes: RouteOptions[];
let url: string;

/** Starts the service again, with the same data folder. */
async function start(): Promise<void> {
  await app?.close();
  access = new Access(folder);
  routes = [];
  app = buildApp({
    registry,
    cameras: new Cameras({ registry }),
    access,
    onRoute: (route) => routes.push(route),
  });
  url = await app.listen({ host: "127.0.0.1", port: 0 });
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

interface Answer {
  status: number | undefined;
  // biome-ignore lint/suspicious/noExplicitAny: each test knows its own answer.
  body: any;
  headers: IncomingHttpHeaders;
}

/** Like fetch, but can send any host, and leaves the path as it is. */
function send(
  method: string,
  path: string,
  headers: Headers = {},
  body?: object,
): Promise<Answer> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const type: Headers =
      text === undefined ? {} : { "content-type": "application/json" };
    request(
      {
        hostname,
        port,
        method,
        path,
        headers: { host: "printers.example", ...type, ...headers },
      },
      (response) => {
        let answer = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          answer += chunk;
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            body: answer === "" ? null : JSON.parse(answer),
            headers: response.headers,
          }),
        );
      },
    )
      .on("error", reject)
      .end(text);
  });
}

const call = (
  method: string,
  path: string,
  options: { headers?: Headers; body?: object } = {},
) => send(method, `/api/v1${path}`, options.headers, options.body);

const logIn = (password = PASSWORD, headers?: Headers) =>
  call("POST", "/session", { body: { password }, headers });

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
      const attempts: Headers[] = [
        {},
        { authorization: "Bearer resinhelm_wrong" },
        { authorization: "Basic eDp5" },
        { cookie: "resinhelm_session=wrong; resinhelm_session=" },
      ];
      for (const headers of attempts) {
        const path = url.replace(":id", "x");
        const { status } = await send(String(method), path, headers);
        expect([method, url, status]).toEqual([method, url, 401]);
      }
    }
  });

  test("other spellings of a path don't get around it", async () => {
    for (const path of [
      "/api/v1/%70rinters",
      "/api/v1/printers/",
      "/api/v1//printers",
      "/API/v1/printers",
      "/api/v1/health/../printers",
      "/api/v1/printers?x=/api/v1/health",
    ]) {
      const { status } = await send("GET", path);
      expect([path, status]).toEqual([path, 401]);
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
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await call("GET", "/printers", { headers })).status).toBe(401);
  });

  test("behind an HTTPS proxy, the cookie is for HTTPS only", async () => {
    const { status, headers } = await logIn(PASSWORD, {
      origin: "https://printers.example",
    });
    expect(status).toBe(200);
    expect(String(headers["set-cookie"])).toContain("; Secure");
  });

  test("a wrong password is refused, and slowed down per address", async () => {
    const guesses = await Promise.all(
      Array.from({ length: 12 }, () => logIn("wrong")),
    );
    const statuses = guesses.map(({ status }) => status).sort();
    expect(statuses).toEqual([...Array(10).fill(401), 429, 429]);
    expect(guesses[0]?.headers["set-cookie"]).toBeUndefined();
    // Now even the right one has to wait, but only from that address.
    expect(await logIn()).toMatchObject({
      status: 429,
      body: { code: "too_many_attempts" },
    });
    expect(await access.logIn(PASSWORD, "10.0.0.8")).toBeTruthy();
  });

  test("right passwords don't count, and don't clear the wrong ones", async () => {
    const guesses = await Promise.all(
      Array.from({ length: 9 }, () => logIn("wrong")),
    );
    expect(guesses.map(({ status }) => status)).toEqual(Array(9).fill(401));
    for (let i = 0; i < 12; i++) expect((await logIn()).status).toBe(200);
    expect((await logIn("wrong")).status).toBe(401);
    expect((await logIn("wrong")).status).toBe(429);
  });

  test("works again after a minute, and ends after 14 days", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    await Promise.all(
      Array.from({ length: 10 }, () =>
        expect(access.logIn("wrong", "a")).rejects.toThrow("wrong"),
      ),
    );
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
      const path = url.replace(":id", token.id);
      const { status } = await send(String(method), path, headers);
      expect([method, url, status]).toEqual([method, url, 403]);
    }
  }
  expect(access.listTokens()).toHaveLength(1);
});

test("live updates end at logout, and when their token is revoked", async () => {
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

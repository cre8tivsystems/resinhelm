import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import type { FastifyInstance } from "fastify";
import { type Browser, chromium, type Page } from "playwright-core";
import { Access } from "../server/access/access.ts";
import { savePassword } from "../server/access/password.ts";
import { buildApp } from "../server/app.ts";
import { Cameras } from "../server/camera/cameras.ts";
import { HOST } from "../server/config.ts";
import { PrinterRegistry } from "../server/printers/printer-registry.ts";
import { SIMULATED_FFMPEG } from "../simulator/simulated-camera.ts";
import { SimulatedNetwork } from "../simulator/simulated-network.ts";

// The built page, in a real browser, with simulated printers.
jest.setTimeout(30_000);

const A = "10.0.0.1";
const B = "10.0.0.2";
const DIST = new URL("../../dist/web/", import.meta.url);
const TYPES: Record<string, string> = {
  css: "text/css",
  js: "text/javascript",
  svg: "image/svg+xml",
};

let browser: Browser;
let page: Page;
let folder: string;
let network: SimulatedNetwork;
let registry: PrinterRegistry;
let app: FastifyInstance;
let url: string;
/** Script errors and dialogs. There should never be any. */
let faults: string[];

beforeAll(async () => {
  browser = await chromium
    .launch({ channel: "chrome" })
    .catch(() => chromium.launch({ channel: "msedge" }));
});

afterAll(() => browser?.close());

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "resinhelm-"));
  network = new SimulatedNetwork();
  registry = new PrinterRegistry({ dataFolder: folder, protocol: network });
  registry.start();
  await serve();

  page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(10_000);
  faults = [];
  page.on("pageerror", (error) => faults.push(error.message));
  page.on("dialog", (dialog) => {
    faults.push(dialog.message());
    void dialog.dismiss();
  });
});

/** Starts the service, with whatever is in the data folder. */
async function serve(port = 0): Promise<void> {
  const cameras = new Cameras({
    registry,
    command: SIMULATED_FFMPEG,
    timing: { settleMs: 300, quietMs: 500 },
  });
  app = buildApp({ registry, cameras, access: new Access(folder) });
  // Jest can't load the plugin that serves these files on Node 22.
  const config = { open: true };
  app.get("/", { config }, (_request, reply) =>
    reply.type("text/html").send(readFileSync(new URL("index.html", DIST))),
  );
  app.get<{ Params: { name: string } }>(
    "/assets/:name",
    { config },
    (request, reply) => {
      const { name } = request.params;
      return reply
        .type(TYPES[name.split(".").at(-1) ?? ""] ?? "text/plain")
        .send(readFileSync(new URL(`assets/${name}`, DIST)));
    },
  );
  url = await app.listen({ host: HOST, port });
}

afterEach(async () => {
  await page.close();
  await app.close();
  registry.stop();
  await network.stop();
  rmSync(folder, { recursive: true });
  expect(faults).toEqual([]);
});

const card = (name: string) => page.getByRole("article", { name });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const shown = (text: string) => page.getByText(text).first().waitFor();

/** The name of what has the keyboard focus. */
function focused(): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body) return "nothing";
    const label = element.getAttribute("aria-label");
    return (label ?? element.textContent ?? "").trim();
  });
}

async function untilFocused(name: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while ((await focused()) !== name && Date.now() < deadline) {
    await page.waitForTimeout(20);
  }
  // The next live update must not take it away again.
  await page.waitForTimeout(300);
  expect(await focused()).toBe(name);
}

/** Presses Tab until something has the focus, as a keyboard user would. */
async function tabTo(name: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if ((await focused()) === name) return;
  }
  throw new Error(`Tab doesn't reach "${name}"`);
}

describe("a printer", () => {
  test("shows its job and readings, and updates by itself", async () => {
    const printer = await network.add(A, "Left");
    await registry.add(A);
    printer.set({
      machine: 1,
      print: 3,
      layer: 412,
      totalLayers: 969,
      elapsedMs: 0,
      estimatedMs: 125 * 60_000,
      fileName: "example.goo",
    });
    await page.goto(url);
    const left = card("Left");
    for (const text of [
      "Printing",
      "example.goo",
      "42%",
      "412 of 969",
      "Time left (estimate)",
      "2 h 5 min",
      "33 °C (target 30 °C)",
      "20,372 of 60,000 (33%)",
    ]) {
      await left.getByText(text, { exact: true }).waitFor();
    }

    printer.set({ layer: 413 });
    await left.getByText("413 of 969").waitFor();
    printer.set({ machine: 0, print: 9, layer: 969 });
    await left.getByText("Complete", { exact: true }).waitFor();
    await left.getByText("100%").waitFor();
  });

  test("shows preheating", async () => {
    const printer = await network.add(A, "Left");
    await registry.add(A);
    printer.set({ machine: 1, print: 1, totalLayers: 9, tank: 21 });
    await page.goto(url);
    await card("Left").getByText("Preheating", { exact: true }).waitFor();
    await shown("The vat is warming up");
  });

  test("shows what went wrong", async () => {
    const printer = await network.add(A, "Left");
    await registry.add(A);
    printer.set({ error: 3 });
    await page.goto(url);
    await card("Left").getByText("Error", { exact: true }).waitFor();
    await shown("sliced for another screen resolution");
  });

  test("is clearly offline, with its last values and their time", async () => {
    const left = await network.add(A, "Left");
    await network.add(B, "Right");
    await registry.add(A);
    await registry.add(B);
    await page.goto(url);
    await card("Left").getByText("Idle", { exact: true }).waitFor();
    await left.stop();
    await card("Left").getByText("Offline", { exact: true }).waitFor();
    await card("Left").getByText("This printer doesn't answer").waitFor();
    await card("Left").getByText("33 °C (target 30 °C)").waitFor();
    const time = await card("Left").locator("time").getAttribute("datetime");
    expect(Date.now() - Date.parse(time ?? "")).toBeLessThan(20_000);
    // The other printer isn't affected.
    await card("Right").getByText("Idle", { exact: true }).waitFor();
  });

  test("says so when the release film limit is unknown", async () => {
    await network.add(A, "Left");
    await registry.add(A);
    await page.goto(url);
    await shown("20,372 of 60,000 (33%)");
    const response = await fetch(`${url}/api/v1/printers`);
    const list = await response.json();
    list.printers[0].releaseFilm.limit = null;
    await page.route("**/api/v1/events", (route) =>
      route.fulfill({
        contentType: "text/event-stream",
        body: `event: printers\ndata: ${JSON.stringify(list)}\n\n`,
      }),
    );
    await page.reload();
    await shown("20,372 (limit unknown)");
  });

  test("names are plain text, never HTML", async () => {
    const attack = "<img src=x onerror=alert(1)>";
    const printer = await network.add(A, attack);
    await registry.add(A);
    printer.set({ machine: 1, print: 3, totalLayers: 9, fileName: attack });
    await page.goto(url);
    await card(attack).getByRole("heading", { name: attack }).waitFor();
    expect(await card(attack).getByText(attack, { exact: true }).count()).toBe(
      2,
    );
    await button(`Remove ${attack}`).click();
    await page.getByRole("heading", { name: `Remove ${attack}?` }).waitFor();
    await button("Find printers").evaluate((element) =>
      (element as HTMLElement).click(),
    );
    await page.getByText("Found 1 printer.").waitFor({ state: "attached" });
    expect(await page.locator("img").count()).toBe(0);
  });
});

describe("the camera", () => {
  const picture = () => page.getByAltText("Live view of Left");
  const until = async (check: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 10_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error("It never happened");
      await page.waitForTimeout(20);
    }
  };

  test("opens on request, shows pictures, and closes when hidden", async () => {
    const { camera } = await network.add(A, "Left");
    await registry.add(A);
    let requests = 0;
    page.on("request", (request) => {
      if (request.url().includes("/camera")) requests++;
    });
    await page.goto(url);
    await shown("Camera streams in use: 0 of 2");
    expect(camera.opened).toBe(0);
    await button("Show camera of Left").click();
    await until(() =>
      picture().evaluate(
        (image) => (image as HTMLImageElement).naturalWidth > 0,
      ),
    );
    await shown("Camera streams in use: 1 of 2");
    // Our own stream is no reason for a warning.
    await page.waitForTimeout(500);
    expect(await page.getByText("not from ResinHelm").count()).toBe(0);

    camera.silent = true;
    await shown("Waiting for the picture");
    camera.silent = false;
    await page
      .getByText("Waiting for the picture")
      .waitFor({ state: "detached" });
    // The page has changed several times, without starting the picture again.
    expect(requests).toBe(1);

    await button("Hide camera of Left").click();
    await until(() => camera.used === 0);
    await shown("Camera streams in use: 0 of 2");
    // It works a second time, and leaving the page closes it too.
    await button("Show camera of Left").click();
    await until(() => camera.used === 1);
    await page.goto("about:blank");
    await until(() => camera.used === 0);
  });

  test("tells when it can't be opened, and what helps", async () => {
    const printer = await network.add(A, "Left");
    printer.camera.used = 1;
    await registry.add(A);
    await page.goto(url);
    await shown("One camera stream is not from ResinHelm.");
    await shown("You can still open the camera.");
    printer.camera.used = 2;
    await shown("The printer allows no more camera streams.");
    await shown("only switching the printer off and on frees it");
    expect(await page.getByText("You can still open").count()).toBe(0);
    await button("Show camera of Left").click({ force: true });
    printer.camera.used = 0;
    printer.set({ machine: 1, print: 3, layer: 2, totalLayers: 9 });
    await shown("The camera can be opened from layer 3");
    expect(await picture().count()).toBe(0);
    expect(printer.camera.opened).toBe(0);
  });
});

test("without printers it explains how to add one", async () => {
  await page.goto(url);
  await page.getByRole("heading", { name: "No printers yet" }).waitFor();
  await shown("Switch on your printer");
  await button("Find printers").click();
  await shown("No printers found.");
});

test("activating a button twice at once does it only once", async () => {
  await page.goto(url);
  await button("Find printers").evaluate((element) => {
    (element as HTMLElement).click();
    (element as HTMLElement).click();
  });
  await shown("No printers found.");
  expect(network.searches).toBe(1);
});

describe("with only a keyboard", () => {
  test("a printer is found, added, renamed and removed", async () => {
    await network.add(A, "Left");
    await page.goto(url);
    await button("Find printers").waitFor();
    await tabTo("Find printers");
    await page.keyboard.press("Enter");
    await shown("Found 1 printer.");
    await tabTo("Add Left");
    await page.keyboard.press("Enter");
    await shown("Added Left.");
    await card("Left").waitFor();
    await untilFocused("Add a printer");
    const outline = await page
      .getByRole("heading", { name: "Add a printer" })
      .evaluate((element) => getComputedStyle(element).outlineStyle);
    expect(outline).toBe("solid");

    await button("Rename Left").focus();
    await page.keyboard.press("Enter");
    await page.getByLabel("New name").waitFor();
    // The old name is selected, so typing replaces it.
    await page.keyboard.type("Right");
    await page.keyboard.press("Enter");
    await card("Right").waitFor();
    await untilFocused("Rename Right");

    await tabTo("Remove Right");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await untilFocused("Remove Right");
    await page.keyboard.press("Enter");
    await tabTo("Remove printer");
    await page.keyboard.press("Enter");
    await shown("Removed Right.");
    await untilFocused("ResinHelm");
    expect(registry.list()).toEqual([]);
  });

  test("a printer is added by address, and refusals are explained", async () => {
    await network.add(A, "Left");
    await page.goto(url);
    const address = page.getByLabel("Or add it by IP address");
    await address.focus();
    await page.keyboard.type("192.0.2.1");
    await page.keyboard.press("Enter");
    await page.getByRole("alert").getByText("on your own network").waitFor();
    await address.fill(B);
    await page.keyboard.press("Enter");
    await page.getByRole("alert").getByText("No printer answered").waitFor();
    await address.fill(A);
    await page.keyboard.press("Enter");
    await card("Left").waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);
    await page.keyboard.press("Enter");
    await shown("Left was already added.");
  });
});

test("it fits a phone, with targets large enough for a finger", async () => {
  const printer = await network.add(
    A,
    "A_long_name_without_any_space".repeat(3),
  );
  await registry.add(A);
  printer.set({
    machine: 1,
    print: 3,
    layer: 1,
    totalLayers: 9,
    fileName: `${"a_very_long_file_name_".repeat(6)}.goo`,
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(url);
  await shown("1 of 9");
  await button("Find printers").click();
  await shown("Found 1 printer.");
  const { overflow, small } = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    small: [...document.querySelectorAll("button, input")].filter(
      (each) =>
        each.checkVisibility() && each.getBoundingClientRect().height < 44,
    ).length,
  }));
  expect(overflow).toBeLessThanOrEqual(0);
  expect(small).toBe(0);
});

test("a lost connection is shown, and comes back by itself", async () => {
  const printer = await network.add(A, "Left");
  await registry.add(A);
  await page.route("**/api/v1/events", (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  await page.goto(url);
  await shown("The connection to ResinHelm is lost");
  printer.set({ machine: 1, print: 6 });
  await page.unroute("**/api/v1/events");
  await card("Left").getByText("Paused", { exact: true }).waitFor();
  expect(await page.getByText("is lost").count()).toBe(0);
});

test("it uses only the public API, and no other website", async () => {
  await network.add(A, "Left");
  const requests: string[] = [];
  page.on("request", (request) => {
    const { origin, pathname } = new URL(request.url());
    if (request.url().startsWith("data:")) return;
    requests.push(
      `${request.method()} ${origin === url ? "" : origin}${pathname}`,
    );
  });
  await page.goto(url);
  await button("Find printers").click();
  await button("Add Left").click();
  await button("Rename Left").click();
  await page.getByLabel("New name").fill("Right");
  await button("Save").click();
  await button("Remove Right").click();
  await button("Remove printer").click();
  await shown("Removed Right.");

  const file = new URL("../../docs/openapi.json", import.meta.url);
  const { paths } = JSON.parse(readFileSync(file, "utf8"));
  const documented = Object.entries(paths).flatMap(([path, methods]) =>
    Object.keys(methods as object).map(
      (method) =>
        new RegExp(
          `^${method.toUpperCase()} ${path.replace(/\{\w+\}/g, "[^/]+")}$`,
        ),
    ),
  );
  const undocumented = requests.filter(
    (request) =>
      !/^GET \/(assets\/[^/]+)?$/.test(request) &&
      !documented.some((pattern) => pattern.test(request)),
  );
  expect(undocumented).toEqual([]);
  expect(requests.filter((request) => request.includes("/api/"))).toHaveLength(
    // The session, the live updates, and one for each of the four actions.
    6,
  );
});

describe("with a password", () => {
  const PASSWORD = "correct horse battery";
  const password = () => page.getByLabel("Password");

  beforeEach(async () => {
    await network.add(A, "Left");
    await registry.add(A);
    await savePassword(folder, PASSWORD);
    await app.close();
    await serve();
    await page.goto(url);
    await password().waitFor();
  });

  const logIn = async () => {
    await password().fill(PASSWORD);
    await page.keyboard.press("Enter");
    await card("Left").waitFor();
  };

  test("it shows printers only after a login, and none after logout", async () => {
    expect(await page.getByText("Left").count()).toBe(0);
    expect(await page.getByRole("alert").count()).toBe(0);
    // Ready to type.
    await page.keyboard.type("wrong");
    await page.keyboard.press("Enter");
    await page.getByRole("alert").getByText("password is wrong").waitFor();
    // The wrong one is selected, so typing replaces it.
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press("Enter");
    await card("Left").waitFor();
    await untilFocused("ResinHelm");
    await page.reload();
    await card("Left").waitFor();

    await button("Log out").click();
    await shown("Logged out.");
    await password().waitFor();
    expect(await card("Left").count()).toBe(0);
    await page.reload();
    await password().waitFor();
  });

  test("a restart of the service asks for the password again", async () => {
    await logIn();
    await app.close();
    await shown("The connection to ResinHelm is lost");
    await serve(Number(new URL(url).port));
    await password().waitFor();
    expect(await card("Left").count()).toBe(0);
    await logIn();
  });

  test("a token is created, used and revoked", async () => {
    await logIn();
    await page.getByLabel("Name of the program").fill("Home Assistant");
    await page.keyboard.press("Enter");
    const field = page.getByLabel("Token for Home Assistant");
    const token = await field.inputValue();
    const status = async () => {
      const headers = { authorization: `Bearer ${token}` };
      return (await fetch(`${url}/api/v1/printers`, { headers })).status;
    };
    expect(await status()).toBe(200);
    // It is shown only once.
    await page.reload();
    await button("Revoke Home Assistant").click();
    expect(await field.count()).toBe(0);
    await button("Revoke token").click();
    await shown("Revoked Home Assistant.");
    await untilFocused("API tokens");
    expect(await status()).toBe(401);
    expect(await button("Revoke Home Assistant").count()).toBe(0);
  });

  test("it fits a phone", async () => {
    await page.setViewportSize({ width: 320, height: 640 });
    const problems = () =>
      page.evaluate(() => ({
        wide: document.documentElement.scrollWidth > window.innerWidth,
        small: [...document.querySelectorAll("button, input")].filter(
          (each) =>
            each.checkVisibility() && each.getBoundingClientRect().height < 44,
        ).length,
      }));
    expect(await problems()).toEqual({ wide: false, small: 0 });
    await logIn();
    await page.getByLabel("Name of the program").fill("A".repeat(100));
    await button("Create token").click();
    await shown("Copy it now.");
    expect(await problems()).toEqual({ wide: false, small: 0 });
  });
});

test("without a password it says nothing about logins", async () => {
  await page.goto(url);
  await button("Find printers").waitFor();
  expect(await button("Log out").count()).toBe(0);
  expect(await page.getByText("API tokens").count()).toBe(0);
});

test("no other website may show it in a frame", async () => {
  const response = await fetch(url);
  expect(response.headers.get("content-security-policy")).toContain(
    "frame-ancestors 'none'",
  );
});

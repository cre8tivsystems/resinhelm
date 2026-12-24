import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, test } from "node:test";
import { Camera } from "../src/camera.ts";
import { Session, type SessionOptions } from "../src/session.ts";
import { FakePrinter, ID, until } from "./fake-printer.ts";

const skip = spawnSync("ffmpeg", ["-version"]).status !== 0 && "ffmpeg is not installed";
let printer: FakePrinter;
let session: Session | undefined;
let lines: string[];

beforeEach(async () => {
  printer = new FakePrinter();
  await printer.start();
  lines = [];
});
afterEach(async () => {
  await session?.stop();
  session = undefined;
  await printer.stop();
});

function run(options: Partial<SessionOptions> = {}, connection = {}): Session {
  session = new Session({
    connection: { url: printer.wsUrl, mainboardId: ID, statusEveryMs: 100, attributesEveryMs: 200, silenceLimitMs: 1000, retryMinMs: 100, retryMaxMs: 400, ...connection },
    camera: { url: printer.cameraUrl },
    mode: "print",
    videoCommand: false,
    log: (line) => line && lines.push(line),
    confirmKill: async () => false,
    reopenDelayMs: 200,
    settleMs: 2000,
    ...options,
  });
  session.start();
  return session;
}
const logged = (text: string) => lines.some((l) => l.includes(text));

test("follows a print, holds the camera, and frees the slot", { skip }, async () => {
  const s = run();
  await until(() => logged("idle"), "idle");
  Object.assign(printer, { machine: 1, print: 3, layer: 2 });
  await until(() => logged("layer 2/100"), "layer 2");
  assert.equal(printer.slots, 0);
  printer.layer = 3;
  await until(() => logged("frames arriving"), "frames");
  assert.equal(printer.slots, 1);
  await until(() => s.totals.streamsPeak === 1, "slot seen");
  printer.print = 9;
  await until(() => logged("closed cleanly"), "camera closed");
  assert.equal(printer.slots, 0);
  assert.equal(printer.teardowns, 1);
  await s.stop();
  const sum = s.summary();
  assert.equal(sum.streamCountReturned, true);
  assert.ok(sum.cameraFrames > 0);
  assert.equal(sum.cameraForcedKills, 0);
  assert.ok(printer.received.every((r) => r.cmd === 0 || r.cmd === 1), "only read commands were sent");
});

test("stopping mid-stream frees the slot, ten times over", { skip }, async () => {
  for (let i = 1; i <= 10; i++) {
    lines = [];
    const s = run({ mode: "now" });
    await until(() => logged("frames arriving"), `frames, round ${i}`);
    await s.stop();
    assert.equal(printer.slots, 0, `round ${i}`);
    assert.equal(s.summary().streamCountReturned, true);
  }
});

test("a killed viewer keeps its slot, and the summary says so", { skip }, async () => {
  const s = run({ mode: "now" });
  await until(() => logged("frames arriving"), "frames");
  await until(() => s.totals.streamsNow === 1, "slot seen");
  const other = new Camera({ url: printer.cameraUrl });
  await until(() => other.frames > 0, "second viewer");
  other.forceKill();
  await s.stop();
  assert.equal(printer.slots, 1);
  assert.equal(s.summary().streamCountReturned, false);
});

test("the camera is not opened when every slot is taken", { skip }, async () => {
  printer.slots = 2;
  const s = run({ mode: "now" });
  await until(() => logged("all slots are in use"), "message");
  assert.equal(s.totals.cameraOpens, 0);
});

test("the video command is used only when asked for", { skip }, async () => {
  const s = run({ mode: "now", videoCommand: true });
  await until(() => logged("frames arriving"), "frames");
  await s.stop();
  assert.deepEqual(printer.received.filter((r) => r.cmd === 386).map((r) => r.data), [{ Enable: 1 }, { Enable: 0 }]);
});

test("reconnects after the printer goes away and comes back", async () => {
  const s = run({ mode: "off" });
  await until(() => logged("idle"), "idle");
  await printer.stopWs();
  await until(() => logged("disconnected"), "disconnect");
  await new Promise((r) => setTimeout(r, 1000));
  await printer.startWs();
  await until(() => s.connection.stats.opened === 2, "reconnect");
  assert.equal(s.connection.stats.dropped, 1);
});

test("a connection that goes quiet is replaced", async () => {
  const s = run({ mode: "off" });
  await until(() => logged("idle"), "idle");
  printer.silent = true;
  await until(() => s.connection.stats.forced > 0, "forced drop");
  printer.silent = false;
  await until(() => s.connection.stats.opened >= 2, "reconnect");
});

test("the camera carries on through a short status outage", { skip }, async () => {
  const s = run({ mode: "now" });
  await until(() => logged("frames arriving"), "frames");
  await printer.stopWs();
  await until(() => logged("disconnected"), "disconnect");
  await printer.startWs();
  await until(() => s.connection.stats.opened === 2, "reconnect");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(s.totals.cameraOpens, 1);
  assert.equal(printer.slots, 1);
});

test("learns the mainboard ID when the lookup got no answer", async () => {
  run({ mode: "off" }, { mainboardId: "" });
  await until(() => logged("idle"), "idle");
});

test("one failed attempt that leaves a slot stuck is not repeated", async () => {
  const s = run({ mode: "now", camera: { url: printer.cameraUrl, command: process.execPath, prefixArgs: ["-e", "process.exit(1)", "--"] } });
  await until(() => s.totals.cameraOpens === 1, "first attempt");
  printer.slots = 1;
  await until(() => logged("left a slot in use"), "message");
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(s.totals.cameraOpens, 1);
});

test("gives up on a camera that keeps failing", async () => {
  const s = run({ mode: "now", camera: { url: printer.cameraUrl, command: process.execPath, prefixArgs: ["-e", "process.exit(1)", "--"] } });
  await until(() => logged("giving up"), "giving up");
  const opens = s.totals.cameraOpens;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(s.totals.cameraOpens, opens);
  assert.equal(opens, 4);
});

test("lost packets are counted, and routine ffmpeg text stays off the screen", async () => {
  // Written in pieces, as a real pipe can deliver it.
  const script = `
    const parts = ["[h264 @ 1] no fr", "ame!\\n[in#0/rtsp @ 1] RTP: mis", "sed 15 packets\\n[in#0/rtsp @ 1] RTP: missed 4 packets\\nreal ", "problem\\n"];
    const next = () => parts.length ? (process.stderr.write(parts.shift()), setTimeout(next, 50)) : console.log("0, 1");
    next();
    process.stdin.once("data", () => process.exit(0));`;
  const s = run({ mode: "now", camera: { url: printer.cameraUrl, command: process.execPath, prefixArgs: ["-e", script, "--"] } });
  await until(() => logged("frames arriving"), "frames");
  await s.stop();
  assert.equal(s.summary().missedVideoPackets, 19);
  assert.ok(s.summary().secondsToFirstFrame !== null);
  assert.ok(logged("ffmpeg: real problem"));
  assert.ok(!logged("no frame!"));
});

test("ffmpeg is forced to stop only when the operator agrees", async () => {
  const stubborn = ["-e", "setInterval(()=>console.log('0, 1'),50)", "--"];
  let asked = 0;
  const s = run({
    mode: "now",
    camera: { url: printer.cameraUrl, command: process.execPath, prefixArgs: stubborn, slowStopMs: 300 },
    confirmKill: async () => (asked++, true),
  });
  await until(() => logged("frames arriving"), "frames");
  await s.stop();
  assert.equal(asked, 1);
  assert.equal(s.summary().cameraForcedKills, 1);
});

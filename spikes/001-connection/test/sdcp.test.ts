import assert from "node:assert/strict";
import { test } from "node:test";
import { pickSamples } from "../src/samples.ts";
import { buildRequest, cameraWanted, describe, parseMessage, type Status } from "../src/sdcp.ts";
import { sameHost } from "../src/session.ts";
import { parseReply } from "../src/udp.ts";

const status = (machine: number[], print = 0, layer = 0): Status => ({ machine, print, layer, totalLayers: 100, error: 0 });

test("only status, attributes and the video switch can be sent", () => {
  for (const [cmd, data] of [[0, {}], [1, {}], [386, { Enable: 0 }], [386, { Enable: 1 }]] as const) {
    assert.equal(JSON.parse(buildRequest(cmd, data, "id", "c")).Data.Cmd, cmd);
  }
  for (let cmd = 0; cmd <= 1000; cmd++) {
    if (cmd !== 0 && cmd !== 1) assert.throws(() => buildRequest(cmd, {}, "id", "c"), /Refused/);
  }
  assert.throws(() => buildRequest(0, { Filename: "x" }, "id", "c"), /Refused/);
  assert.throws(() => buildRequest(386, { Enable: 1, Other: 1 }, "id", "c"), /Refused/);
});

test("the camera stays closed in the first layers and once a print is ending", () => {
  assert.equal(cameraWanted("print", status([0])), false);
  assert.equal(cameraWanted("now", status([0])), true);
  assert.equal(cameraWanted("now", status([1], 3, 2)), false);
  assert.equal(cameraWanted("print", status([1], 3, 2)), false);
  assert.equal(cameraWanted("print", status([1], 3, 3)), true);
  assert.equal(cameraWanted("print", status([1], 6, 50)), true);
  assert.equal(cameraWanted("print", status([1], 9, 100)), false);
  assert.equal(cameraWanted("off", status([1], 3, 50)), false);
});

test("messages with missing or unexpected parts don't crash the reader", () => {
  for (const raw of [null, 5, "x", [], {}, { Topic: 7 }, { Topic: "sdcp/status/a" }, { Topic: "sdcp/status/a", Status: { CurrentStatus: "?" } }]) {
    assert.ok(parseMessage(raw).kind);
  }
  assert.match(describe(status([99])), /unknown\(99\)/);
});

test("discovery replies are read in both known shapes", () => {
  const fields = { MainboardID: "m", Name: "n", MachineName: "x", FirmwareVersion: "f", ProtocolVersion: "V3.0.0" };
  assert.equal(parseReply(JSON.stringify({ Id: "c", Data: fields }), "1.2.3.4")?.mainboardId, "m");
  assert.equal(parseReply(JSON.stringify({ Id: "c", Data: { Attributes: fields } }), "1.2.3.4")?.mainboardId, "m");
  assert.equal(parseReply("not json", "1.2.3.4"), undefined);
});

test("a stream address on another host is refused", () => {
  assert.equal(sameHost("rtsp://10.0.0.5:554/video", "rtsp://10.0.0.5:554/video"), "rtsp://10.0.0.5:554/video");
  assert.equal(sameHost("10.0.0.5:554/video", "rtsp://10.0.0.5:554/video"), "rtsp://10.0.0.5:554/video");
  assert.throws(() => sameHost("rtsp://10.0.0.6/video", "rtsp://10.0.0.5:554/video"));
  assert.throws(() => sameHost("file:///etc/passwd", "rtsp://10.0.0.5:554/video"));
});

test("samples contain no identifying details", () => {
  const secrets = ["abcdef0123456789", "192.0.2.10", "Blue Dragon.goo", "Studio printer", "surprise"];
  const line = JSON.stringify({ time: "t", raw: { Topic: "sdcp/status/abcdef0123456789", MainboardID: "abcdef0123456789", TimeStamp: 1766000000, Status: { CurrentStatus: [1], NewField: "surprise", PrintInfo: { Status: 3, Filename: "Blue Dragon.goo" } }, Attributes: { MainboardIP: "192.0.2.10", Name: "Studio printer", FirmwareVersion: "V1.5.6" } } });
  const out = JSON.stringify([...pickSamples([line, line, ""])]);
  for (const s of secrets) assert.ok(!out.includes(s), s);
  assert.ok(out.includes("V1.5.6"));
  assert.ok(!out.includes("1766000000"));
});

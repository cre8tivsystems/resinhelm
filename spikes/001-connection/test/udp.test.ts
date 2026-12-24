import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { find, routes } from "../src/udp.ts";

test("a printer that misses the first two questions is still found", async () => {
  const printer = createSocket("udp4");
  let heard = 0;
  printer.on("message", (_m, from) => {
    if (++heard >= 3) printer.send(JSON.stringify({ Id: "c", Data: { MainboardID: "m", MachineName: "x" } }), from.port, from.address);
  });
  await new Promise<void>((r) => printer.bind(0, "127.0.0.1", r));
  const found = await find("127.0.0.1", 1000, (printer.address() as AddressInfo).port);
  printer.close();
  assert.equal(found.length, 1);
  assert.equal(heard, 3);
});

test("silence gives an empty list", async () => {
  assert.deepEqual(await find("127.0.0.1", 200, 9), []);
});

test("a broadcast goes out through every real adapter", () => {
  const a = (address: string, netmask: string, internal = false) => ({ address, netmask, internal, family: "IPv4" as const, mac: "", cidr: null });
  const list = routes("255.255.255.255", { lo: [a("127.0.0.1", "255.0.0.0", true)], wifi: [a("10.0.5.20", "255.255.252.0")], docker: [a("172.17.0.1", "255.255.0.0")] });
  assert.deepEqual(list, [
    { from: "10.0.5.20", to: "255.255.255.255" },
    { from: "10.0.5.20", to: "10.0.7.255" },
    { from: "172.17.0.1", to: "255.255.255.255" },
    { from: "172.17.0.1", to: "172.17.255.255" },
  ]);
  assert.deepEqual(routes("10.0.5.9"), [{ from: undefined, to: "10.0.5.9" }]);
});

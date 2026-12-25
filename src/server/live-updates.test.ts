import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect, test } from "@jest/globals";
import { LiveUpdates } from "./live-updates.ts";

/** Records what is written, and can pretend that its connection is full. */
class FakeResponse extends EventEmitter {
  written: string[] = [];
  full = false;
  ended = false;
  destroyed = false;
  started = false;
  writeHead(): void {
    this.started = true;
  }
  write(text: string): boolean {
    this.written.push(text);
    return !this.full;
  }
  end(): void {
    this.ended = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

let state = "1";
let updates: LiveUpdates;

function connect(keepAliveMs = 60_000): FakeResponse {
  updates = new LiveUpdates({ read: () => state, gatherMs: 20, keepAliveMs });
  const response = new FakeResponse();
  updates.add(response as unknown as ServerResponse);
  return response;
}

const event = (data: string) => `event: printers\ndata: ${data}\n\n`;

afterEach(() => {
  updates.close();
  state = "1";
});

test("the current state comes first, and changes are sent together", async () => {
  const client = connect();
  expect(client.written).toEqual([event("1")]);
  for (state of ["2", "3", "4"]) updates.changed();
  await sleep(100);
  expect(client.written).toEqual([event("1"), event("4")]);
});

test("a client gets no half answer when the state can't be read", () => {
  updates = new LiveUpdates({
    read: () => {
      throw new Error("No state");
    },
  });
  const response = new FakeResponse();
  expect(() => updates.add(response as unknown as ServerResponse)).toThrow();
  expect(response).toMatchObject({ started: false, written: [] });
});

test("a slow client gets the newest state once it has caught up", async () => {
  const client = connect();
  client.full = true;
  state = "2";
  updates.changed();
  await sleep(50);
  for (state of ["3", "4"]) {
    updates.changed();
    await sleep(50);
  }
  expect(client.written).toEqual([event("1"), event("2")]);

  client.full = false;
  client.emit("drain");
  expect(client.written.slice(2)).toEqual([event("4")]);
});

test("a quiet connection is kept alive with comments", async () => {
  const client = connect(20);
  await sleep(100);
  expect(client.written.slice(1)).toContain(": still here\n\n");
});

test("a client that left gets nothing more", async () => {
  const client = connect(20);
  client.emit("close");
  updates.changed();
  await sleep(100);
  expect(client.written).toEqual([event("1")]);
});

test("closing ends every client, and cuts off one that reads nothing", async () => {
  const client = connect();
  const stuck = new FakeResponse();
  stuck.full = true;
  updates.add(stuck as unknown as ServerResponse);
  updates.close();
  expect(client).toMatchObject({ ended: true, destroyed: false });
  expect(stuck).toMatchObject({ ended: true, destroyed: true });
});

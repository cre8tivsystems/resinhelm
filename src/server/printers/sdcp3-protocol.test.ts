import { readFileSync } from "node:fs";
import { describe, expect, test } from "@jest/globals";
import type { PrinterState } from "./driver.ts";
import { buildRequest, parseMessage } from "./sdcp3-protocol.ts";

function sample(name: string) {
  const url = new URL(`../../simulator/samples/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

/** Reads a status built from a recorded one, with some values changed. */
function readStatus(status: object, printInfo: object = {}) {
  const message = sample("status-1-3");
  Object.assign(message.Status.PrintInfo, printInfo);
  Object.assign(message.Status, status);
  const parsed = parseMessage(JSON.stringify(message));
  if (parsed.kind !== "status") throw new Error("Not read as a status");
  return parsed.update;
}

describe("requests", () => {
  test.each([0, 1])("command %d is allowed, without any data", (command) => {
    const request = JSON.parse(buildRequest(command, "abc"));
    expect(request.Data).toMatchObject({ Cmd: command, Data: {} });
    expect(request.Topic).toBe("sdcp/request/abc");
  });

  test("every other command is refused", () => {
    const others: unknown[] = [-1, 0.5, Number.NaN, "0", "1", null, undefined];
    for (let command = 2; command <= 65_535; command++) others.push(command);
    const accepted = others.filter((command) => {
      try {
        buildRequest(command as number, "abc");
        return true;
      } catch {
        return false;
      }
    });
    expect(accepted).toEqual([]);
  });
});

describe("states of recorded messages", () => {
  test.each<[string, PrinterState]>([
    ["status-0-0", "idle"],
    ["status-0-9", "complete"],
    ["status-1-0", "preparing"],
    ["status-1-1", "preparing"],
    ["status-1-2", "preparing"],
    ["status-1-3", "printing"],
    ["status-1-4", "printing"],
    ["status-1-7", "stopping"],
  ])("%s is %s", (name, state) => {
    const message = parseMessage(JSON.stringify(sample(name)));
    expect(message).toMatchObject({ kind: "status", update: { state } });
  });
});

describe("states", () => {
  test("self-check is not ready, and not an error", () => {
    const update = readStatus({ CurrentStatus: [4] }, { Status: 0 });
    expect(update).toMatchObject({ state: "not_ready", error: null });
  });

  test.each<[number, PrinterState]>([
    [5, "pausing"],
    [6, "paused"],
    [8, "stopped"],
    [10, "checking_file"],
  ])("print status %d is %s", (Status, state) => {
    expect(readStatus({}, { Status }).state).toBe(state);
  });

  test("a file transfer is transferring", () => {
    expect(readStatus({ CurrentStatus: [2] }).state).toBe("transferring");
  });

  test("lowering between later layers is printing", () => {
    const update = readStatus({}, { Status: 2, CurrentLayer: 12 });
    expect(update.state).toBe("printing");
  });

  test.each([
    ["the heater reports it is on", { HeatStatus: 1 }],
    ["the tank is below its target", { TempOfTank: 22, TempTargetTank: 30 }],
  ])("a job at layer 0 is preheating when %s", (_, status) => {
    expect(readStatus(status, { Status: 1 }).state).toBe("preheating");
    // Exposing the first layer is printing, even at layer 0.
    expect(readStatus(status, { Status: 3 }).state).toBe("printing");
  });

  test.each([
    ["machine status", { CurrentStatus: [77] }, {}, { machineStatus: [77] }],
    ["print status", {}, { Status: 77 }, { printStatus: 77 }],
    ["text status", { CurrentStatus: "?" }, {}, { machineStatus: "?" }],
  ])(
    "an unknown %s is unknown and keeps the raw value",
    (_, status, print, raw) => {
      const update = readStatus(status, print);
      expect(update.state).toBe("unknown");
      expect(update.diagnostics).toMatchObject(raw);
    },
  );

  test("a known error is named, and an unknown one keeps its number", () => {
    const idle = { CurrentStatus: [0] };
    expect(readStatus(idle, { ErrorNumber: 2 })).toMatchObject({
      state: "error",
      error: "file_read_failed",
    });
    expect(readStatus(idle, { ErrorNumber: 99 })).toMatchObject({
      state: "error",
      error: "unknown",
      diagnostics: { errorNumber: 99 },
    });
  });
});

describe("states when the printer reports more than one thing", () => {
  test("a finished print is complete, even with an old error number", () => {
    const update = readStatus(
      { CurrentStatus: [0] },
      { Status: 9, ErrorNumber: 2 },
    );
    expect(update).toMatchObject({
      state: "complete",
      error: "file_read_failed",
    });
  });

  test("a stopped print with an error is an error", () => {
    const update = readStatus(
      { CurrentStatus: [0] },
      { Status: 8, ErrorNumber: 2 },
    );
    expect(update.state).toBe("error");
  });

  test("a later layer is printing, even without a total", () => {
    const update = readStatus(
      { HeatStatus: 1 },
      { Status: 2, CurrentLayer: 12, TotalLayer: 0 },
    );
    expect(update).toMatchObject({ state: "printing", layer: null });
  });

  test("a job without a layer is not preheating", () => {
    const update = readStatus(
      { HeatStatus: 1 },
      { Status: 1, CurrentLayer: null },
    );
    expect(update.state).toBe("preparing");
  });

  test.each<[number, PrinterState]>([
    [4, "not_ready"],
    [2, "transferring"],
    [3, "cleaning_or_testing"],
  ])(
    "machine status %d decides alone, and an unknown print status is kept",
    (code, state) => {
      const update = readStatus({ CurrentStatus: [code] }, { Status: 77 });
      expect(update).toMatchObject({ state, diagnostics: { printStatus: 77 } });
    },
  );
});
describe("values", () => {
  test("a running print has its job, progress, time and temperatures", () => {
    const update = readStatus({}, { CurrentLayer: 323, CurrentTicks: 111_918 });
    expect(update).toMatchObject({
      fileName: "example-filename",
      layer: 323,
      totalLayers: 969,
      estimatedRemainingMs: 10_000_000,
      temperatures: { tank: 33, tankTarget: 30 },
      releaseFilmUsed: 20_372,
    });
    expect(update.progress).toBeCloseTo(1 / 3);
  });

  test("without a job there is no layer, progress or time", () => {
    const message = parseMessage(JSON.stringify(sample("status-0-0")));
    expect(message).toMatchObject({
      update: {
        fileName: null,
        layer: null,
        totalLayers: null,
        progress: null,
        estimatedRemainingMs: null,
      },
    });
  });

  test.each([
    ["receiving a file", 2],
    ["an exposure test", 3],
  ])("%s shows no job, unless the printer is printing", (_, code) => {
    const last = { Status: 0, CurrentLayer: 337, TotalLayer: 337 };
    expect(readStatus({ CurrentStatus: [code] }, last)).toMatchObject({
      fileName: null,
      layer: null,
      totalLayers: null,
      progress: null,
    });
    const current = { Status: 3, CurrentLayer: 12, TotalLayer: 337 };
    expect(readStatus({ CurrentStatus: [1, code] }, current)).toMatchObject({
      state: "printing",
      layer: 12,
      totalLayers: 337,
    });
  });

  test("a print that is starting doesn't show the finished one", () => {
    const update = readStatus(
      { CurrentStatus: [1] },
      {
        Status: 0,
        CurrentLayer: 337,
        TotalLayer: 337,
        TotalTicks: 5,
        CurrentTicks: 5,
      },
    );
    expect(update).toMatchObject({
      state: "preparing",
      fileName: null,
      layer: null,
      totalLayers: null,
      progress: null,
      estimatedRemainingMs: null,
    });
  });

  test("an idle printer has no job, even if it reports its last one", () => {
    const update = readStatus(
      { CurrentStatus: [0] },
      { Status: 0, CurrentLayer: 969, TotalLayer: 969 },
    );
    expect(update).toMatchObject({
      state: "idle",
      fileName: null,
      layer: null,
      totalLayers: null,
      progress: null,
    });
  });

  test("attributes are read", () => {
    const message = parseMessage(JSON.stringify(sample("attributes")));
    expect(message).toMatchObject({
      kind: "attributes",
      update: {
        name: "example-name",
        model: "Saturn 4 Ultra 16K",
        firmware: "V1.5.9",
        releaseFilmLimit: 60_000,
        hasCamera: true,
        cameraStreamsUsed: 0,
        cameraStreamLimit: 2,
      },
    });
  });
});

test.each([
  "",
  "pong",
  "{",
  "null",
  "[]",
  "7",
  '"text"',
  "{}",
  '{"Topic":7}',
  '{"Topic":"sdcp/status/x"}',
  '{"Topic":"sdcp/status/x","Status":null}',
  '{"Topic":"sdcp/attributes/x","Attributes":[]}',
])("the malformed message %j is ignored", (text) => {
  expect(parseMessage(text)).toEqual({ kind: "other" });
});

test("a status with wrong types is unknown, without made-up values", () => {
  const text =
    '{"Topic":"sdcp/status/x","Status":{"CurrentStatus":{},"TempOfTank":"hot","PrintInfo":{"Status":[],"CurrentLayer":-1,"TotalLayer":"9","Filename":5}}}';
  expect(parseMessage(text)).toMatchObject({
    kind: "status",
    update: {
      state: "unknown",
      fileName: null,
      layer: null,
      progress: null,
      temperatures: { tank: null, tankTarget: null, uvLed: null },
    },
  });
});

import { randomUUID } from "node:crypto";
import type { PrinterError, PrinterSnapshot, PrinterState } from "./driver.ts";

export const STATUS = 0;
export const ATTRIBUTES = 1;

/**
 * The only place a printer request is built. Only reading status and attributes
 * is allowed, and neither takes any data.
 */
export function buildRequest(command: number, mainboardId: string): string {
  if (command !== STATUS && command !== ATTRIBUTES) {
    throw new Error(`Printer command ${command} is not allowed`);
  }
  return JSON.stringify({
    Id: "",
    Data: {
      Cmd: command,
      Data: {},
      RequestID: randomUUID().replaceAll("-", ""),
      MainboardID: mainboardId,
      TimeStamp: Math.floor(Date.now() / 1000),
      From: 0,
    },
    Topic: `sdcp/request/${mainboardId}`,
  });
}

type StatusUpdate = Pick<
  PrinterSnapshot,
  | "state"
  | "fileName"
  | "layer"
  | "totalLayers"
  | "progress"
  | "estimatedRemainingMs"
  | "temperatures"
  | "error"
  | "diagnostics"
> & { releaseFilmUsed: number | null };

type AttributesUpdate = Pick<PrinterSnapshot, "name" | "model" | "firmware"> & {
  releaseFilmLimit: number | null;
  hasCamera: boolean;
  cameraStreamsUsed: number | null;
  cameraStreamLimit: number | null;
};

export type Message =
  | { kind: "status"; mainboardId: string | null; update: StatusUpdate }
  | { kind: "attributes"; mainboardId: string | null; update: AttributesUpdate }
  | { kind: "other" };

/** Reads a message from a printer. Never throws, whatever the text is. */
export function parseMessage(text: string): Message {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "other" };
  }
  if (!isObject(raw) || typeof raw.Topic !== "string") return { kind: "other" };
  const mainboardId = nonEmpty(raw.MainboardID);

  if (raw.Topic.startsWith("sdcp/status/") && isObject(raw.Status)) {
    return { kind: "status", mainboardId, update: readStatus(raw.Status) };
  }
  if (raw.Topic.startsWith("sdcp/attributes/") && isObject(raw.Attributes)) {
    const attributes = raw.Attributes;
    return {
      kind: "attributes",
      mainboardId,
      update: {
        name: nonEmpty(attributes.Name),
        model: nonEmpty(attributes.MachineName),
        firmware: nonEmpty(attributes.FirmwareVersion),
        releaseFilmLimit: count(attributes.ReleaseFilmMax),
        hasCamera:
          Array.isArray(attributes.Capabilities) &&
          attributes.Capabilities.includes("VIDEO_STREAM"),
        cameraStreamsUsed: count(attributes.NumberOfVideoStreamConnected),
        cameraStreamLimit: count(attributes.MaximumVideoStreamAllowed),
      },
    };
  }
  return { kind: "other" };
}

const MACHINE = {
  idle: 0,
  printing: 1,
  transferring: 2,
  exposureTest: 3,
  selfCheck: 4,
} as const;
const MACHINE_CODES: readonly unknown[] = Object.values(MACHINE);

const PRINT = {
  idle: 0,
  homing: 1,
  lowering: 2,
  exposing: 3,
  lifting: 4,
  pausing: 5,
  paused: 6,
  stopping: 7,
  stopped: 8,
  complete: 9,
  checkingFile: 10,
} as const;
const PRINT_CODES: readonly unknown[] = Object.values(PRINT);

const ERRORS: Record<number, PrinterError> = {
  1: "file_check_failed",
  2: "file_read_failed",
  3: "resolution_mismatch",
  4: "format_mismatch",
  5: "model_mismatch",
};

function readStatus(status: Record<string, unknown>): StatusUpdate {
  const print = isObject(status.PrintInfo) ? status.PrintInfo : {};
  const machine = Array.isArray(status.CurrentStatus)
    ? status.CurrentStatus
    : [status.CurrentStatus];
  // The printer reports 0 of 0 when it hasn't had a job yet.
  const totalLayers = count(print.TotalLayer) || null;
  const layer = totalLayers === null ? null : count(print.CurrentLayer);
  const temperatures = {
    tank: number(status.TempOfTank),
    tankTarget: number(status.TempTargetTank),
    uvLed: number(status.TempOfUVLED),
  };
  const error = readError(print.ErrorNumber);
  const state = readState({
    machine,
    print: print.Status,
    // Not the layer shown: that one is empty when the total is missing.
    layer: count(print.CurrentLayer),
    heating: isHeating(status.HeatStatus, temperatures),
    failed: error !== null,
  });
  // Without a print, the printer still reports its last job. A new print starts
  // with one such message too: its print status is still idle.
  const active = machine.includes(MACHINE.printing);
  const showsLastJob =
    state === "idle" ||
    state === "transferring" ||
    state === "cleaning_or_testing" ||
    (active && print.Status === PRINT.idle && layer !== 0);
  const job = showsLastJob
    ? { fileName: null, layer: null, totalLayers: null }
    : { fileName: nonEmpty(print.Filename), layer, totalLayers };

  return {
    state,
    ...job,
    progress:
      job.layer === null || job.totalLayers === null
        ? null
        : Math.min(1, job.layer / job.totalLayers),
    estimatedRemainingMs:
      active && !showsLastJob
        ? remaining(count(print.CurrentTicks), count(print.TotalTicks))
        : null,
    temperatures,
    error,
    releaseFilmUsed: count(status.ReleaseFilm),
    diagnostics: {
      machineStatus: status.CurrentStatus,
      printStatus: print.Status,
      errorNumber: print.ErrorNumber,
      heatStatus: status.HeatStatus,
    },
  };
}

interface StateInput {
  machine: unknown[];
  print: unknown;
  layer: number | null;
  heating: boolean;
  failed: boolean;
}

function readState(input: StateInput): PrinterState {
  const { machine, print, layer, heating, failed } = input;
  if (
    machine.length === 0 ||
    !machine.every((code) => MACHINE_CODES.includes(code))
  ) {
    return "unknown";
  }
  const active = machine.includes(MACHINE.printing);
  // During these the print status says nothing, so it isn't checked.
  if (machine.includes(MACHINE.selfCheck)) return "not_ready";
  // The protocol allows several codes at once, though the 16K never sent more
  // than one. A print matters most.
  if (!active) {
    if (machine.includes(MACHINE.transferring)) return "transferring";
    // The 16K also reports this while it cleans the tank.
    if (machine.includes(MACHINE.exposureTest)) return "cleaning_or_testing";
  }
  if (!PRINT_CODES.includes(print)) return "unknown";

  // An old error number must not hide a finish.
  if (print === PRINT.complete) return "complete";
  if (failed && !active) return "error";

  // These mean the same whether or not the printer still calls itself active.
  // A normal finish is "stopping" for a while, then "complete". In the recorded
  // finish the printer never sent "stopped" in between.
  if (print === PRINT.stopping) return "stopping";
  if (print === PRINT.stopped) return "stopped";
  if (print === PRINT.checkingFile) return "checking_file";
  if (!active) return "idle";

  if (print === PRINT.pausing) return "pausing";
  if (print === PRINT.paused) return "paused";
  if (print === PRINT.exposing || print === PRINT.lifting) return "printing";
  // Only seen in the first message of a print, never between layers. The layer
  // is still that of the last job.
  if (print === PRINT.idle && layer !== 0) return "preparing";
  // Homing or lowering. Between later layers this is normal printing.
  if (layer !== null && layer > 0) return "printing";
  return heating && layer === 0 ? "preheating" : "preparing";
}

/** Not confirmed on a cold printer yet. See "Known printer behaviour" in the PRD. */
function isHeating(
  heatStatus: unknown,
  { tank, tankTarget }: PrinterSnapshot["temperatures"],
): boolean {
  if (typeof heatStatus === "number" && heatStatus !== 0) return true;
  return tank !== null && tankTarget !== null && tank < tankTarget;
}

function readError(code: unknown): PrinterError | null {
  if (code === 0 || code === undefined || code === null) return null;
  return (typeof code === "number" ? ERRORS[code] : undefined) ?? "unknown";
}

function remaining(current: number | null, total: number | null) {
  // The total is 0 until the printer has worked out an estimate.
  if (current === null || !total) return null;
  return Math.max(0, total - current);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function count(value: unknown): number | null {
  const n = number(value);
  return n !== null && n >= 0 ? n : null;
}

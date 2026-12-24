import { randomBytes } from "node:crypto";

export const CMD_STATUS = 0;
export const CMD_ATTRIBUTES = 1;
export const CMD_VIDEO_STREAM = 386;

export type Json = Record<string, unknown>;

/**
 * The only place a printer request is built. Anything that could change a print,
 * a file or a setting is refused here, whatever the caller asks for.
 */
export function buildRequest(cmd: number, data: Json, mainboardId: string, connectionId: string): string {
  const keys = Object.keys(data);
  const allowed =
    ((cmd === CMD_STATUS || cmd === CMD_ATTRIBUTES) && keys.length === 0) ||
    (cmd === CMD_VIDEO_STREAM && keys.length === 1 && (data.Enable === 0 || data.Enable === 1));
  if (!allowed) throw new Error(`Refused: command ${cmd} is not allowed in this test`);
  return JSON.stringify({
    Id: connectionId,
    Data: {
      Cmd: cmd,
      Data: data,
      RequestID: randomBytes(16).toString("hex"),
      MainboardID: mainboardId,
      TimeStamp: Math.floor(Date.now() / 1000),
      From: 0,
    },
    Topic: `sdcp/request/${mainboardId}`,
  });
}

export function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export interface Status {
  machine: number[];
  print: number | undefined;
  layer: number | undefined;
  totalLayers: number | undefined;
  error: number | undefined;
}

export type Message =
  | { kind: "status"; mainboardId: string; status: Status }
  | { kind: "attributes"; mainboardId: string; streams: number | undefined; maxStreams: number | undefined; firmware: string | undefined }
  | { kind: "response"; mainboardId: string; cmd: number | undefined; ack: number | undefined; videoUrl: string | undefined }
  | { kind: "other"; mainboardId: string };

export function parseMessage(raw: unknown): Message {
  if (!isObject(raw)) return { kind: "other", mainboardId: "" };
  const topic = typeof raw.Topic === "string" ? raw.Topic : "";
  const data = isObject(raw.Data) ? raw.Data : {};
  const id = raw.MainboardID ?? data.MainboardID ?? topic.split("/")[2];
  const mainboardId = typeof id === "string" ? id : "";

  const status = raw.Status ?? data.Status;
  if (topic.startsWith("sdcp/status/") && isObject(status)) {
    const info = isObject(status.PrintInfo) ? status.PrintInfo : {};
    const current = Array.isArray(status.CurrentStatus) ? status.CurrentStatus : [status.CurrentStatus];
    return {
      kind: "status",
      mainboardId,
      status: {
        machine: current.filter((s): s is number => typeof s === "number"),
        print: num(info.Status),
        layer: num(info.CurrentLayer),
        totalLayers: num(info.TotalLayer),
        error: num(info.ErrorNumber),
      },
    };
  }
  const attrs = raw.Attributes ?? data.Attributes;
  if (topic.startsWith("sdcp/attributes/") && isObject(attrs)) {
    return {
      kind: "attributes",
      mainboardId,
      streams: num(attrs.NumberOfVideoStreamConnected),
      maxStreams: num(attrs.MaximumVideoStreamAllowed),
      firmware: typeof attrs.FirmwareVersion === "string" ? attrs.FirmwareVersion : undefined,
    };
  }
  if (topic.startsWith("sdcp/response/")) {
    const body = isObject(data.Data) ? data.Data : {};
    return {
      kind: "response",
      mainboardId,
      cmd: num(data.Cmd),
      ack: num(body.Ack),
      videoUrl: typeof body.VideoUrl === "string" ? body.VideoUrl : undefined,
    };
  }
  return { kind: "other", mainboardId };
}

const MACHINE = ["idle", "printing", "transferring file", "exposure test", "self-check"];
const PRINT = ["idle", "homing", "lowering", "exposing", "lifting", "pausing", "paused", "stopping", "stopped", "complete", "checking file"];

export function describe(s: Status): string {
  const machine = s.machine.map((m) => MACHINE[m] ?? `unknown(${m})`).join("+") || "unknown";
  if (!s.machine.includes(1)) return machine;
  const print = s.print === undefined ? "unknown" : (PRINT[s.print] ?? `unknown(${s.print})`);
  const error = s.error ? `, error ${s.error}` : "";
  return `${machine}, ${print}, layer ${s.layer ?? "?"}/${s.totalLayers ?? "?"}${error}`;
}

export type CameraMode = "print" | "now" | "off";
export const FIRST_CAMERA_LAYER = 3;

/**
 * Whether the camera should be open. Other owners report that opening it during
 * the first layers can jam the stream, so no mode opens it then.
 */
export function cameraWanted(mode: CameraMode, s: Status): boolean {
  if (mode === "off") return false;
  const printing = s.machine.includes(1);
  if (!printing) return mode === "now";
  const ending = s.print === 7 || s.print === 8 || s.print === 9;
  return !ending && (s.layer ?? 0) >= FIRST_CAMERA_LAYER;
}

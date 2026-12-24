import { Camera, type CameraOptions } from "./camera.ts";
import { Connection, type ConnectionOptions } from "./connection.ts";
import { cameraWanted, CMD_ATTRIBUTES, CMD_VIDEO_STREAM, describe, type CameraMode, type Message, type Status } from "./sdcp.ts";

export interface SessionOptions {
  connection: ConnectionOptions;
  camera: CameraOptions;
  mode: CameraMode;
  /** Ask the printer to turn the stream on first (command 386). */
  videoCommand: boolean;
  log: (line: string, raw?: unknown) => void;
  /** Called when ffmpeg is slow to quit; return true to force it. */
  confirmKill: () => Promise<boolean>;
  maxReopens?: number;
  reopenDelayMs?: number;
  settleMs?: number;
}

/** Connects the live status to the camera and keeps score. */
export class Session {
  readonly connection: Connection;
  private readonly o: SessionOptions;
  private camera: Camera | undefined;
  private busy = false;
  private reopenAt = 0;
  private failures = 0;
  private gaveUp = false;
  /** Slots in use before an attempt that ended without any frames. */
  private slotsBeforeFailure: number | undefined;
  private stopping = false;
  private lastLine = "";
  private lastStreams = "";
  private fullLogged = false;
  private readonly startedAt = Date.now();
  readonly totals = {
    firmware: undefined as string | undefined,
    cameraOpens: 0,
    cameraUnexpectedExits: 0,
    forcedKills: 0,
    frames: 0,
    longestFrameGapMs: 0,
    missedPackets: 0,
    firstFrameMs: undefined as number | undefined,
    streamsAtStart: undefined as number | undefined,
    streamsPeak: undefined as number | undefined,
    streamsNow: undefined as number | undefined,
    streamsMax: undefined as number | undefined,
    lastLayer: undefined as number | undefined,
  };

  constructor(o: SessionOptions) {
    this.o = o;
    this.connection = new Connection(o.connection);
    this.connection.on("open", () => o.log("connected"));
    this.connection.on("closed", (why: string, retry: number) => o.log(`disconnected: ${why}; retrying in ${retry / 1000}s`));
    this.connection.on("raw", (raw: unknown) => o.log("", raw));
    this.connection.on("message", (m: Message) => this.onMessage(m));
  }

  start(): void {
    this.connection.start();
  }

  /** Camera first, then a last look at the slot count, then the connection. */
  async stop(): Promise<void> {
    this.stopping = true;
    while (this.busy) await new Promise((r) => setTimeout(r, 50));
    await this.closeCamera("shutting down");
    if (this.totals.cameraOpens > 0 && this.connection.isOpen) {
      const target = this.totals.streamsAtStart ?? 0;
      const deadline = Date.now() + (this.o.settleMs ?? 15_000);
      do {
        const reply = this.connection.waitFor((m) => m.kind === "attributes", 3000);
        this.connection.send(CMD_ATTRIBUTES);
        await reply;
        if ((this.totals.streamsNow ?? 0) <= target) break;
        await new Promise((r) => setTimeout(r, 500));
      } while (Date.now() < deadline);
    }
    this.connection.close();
  }

  summary() {
    const t = this.totals;
    const c = this.connection.stats;
    const seconds = (ms: number) => Math.round(ms / 100) / 10;
    return {
      firmware: t.firmware ?? "unknown",
      ranForSeconds: seconds(Date.now() - this.startedAt),
      connections: c.opened,
      droppedConnections: c.dropped,
      droppedForSilence: c.forced,
      longestSilenceWhileConnectedSeconds: seconds(c.longestSilenceMs),
      lastLayer: t.lastLayer ?? null,
      cameraOpens: t.cameraOpens,
      cameraUnexpectedExits: t.cameraUnexpectedExits,
      cameraForcedKills: t.forcedKills,
      cameraFrames: t.frames,
      longestFrameGapSeconds: seconds(t.longestFrameGapMs),
      secondsToFirstFrame: t.firstFrameMs === undefined ? null : seconds(t.firstFrameMs),
      missedVideoPackets: t.missedPackets,
      streamCountAtStart: t.streamsAtStart ?? null,
      streamCountPeak: t.streamsPeak ?? null,
      streamCountAtEnd: t.streamsNow ?? null,
      streamCountLimit: t.streamsMax ?? null,
      streamCountReturned:
        t.cameraOpens === 0 || t.streamsAtStart === undefined || t.streamsNow === undefined
          ? null
          : t.streamsNow <= t.streamsAtStart,
    };
  }

  private onMessage(m: Message): void {
    if (m.kind === "attributes") {
      const t = this.totals;
      t.firmware ??= m.firmware;
      t.streamsMax = m.maxStreams ?? t.streamsMax;
      if (m.streams !== undefined) {
        t.streamsNow = m.streams;
        t.streamsAtStart ??= m.streams;
        t.streamsPeak = Math.max(t.streamsPeak ?? 0, m.streams);
        const line = `camera slots in use: ${m.streams} of ${m.maxStreams ?? "?"}`;
        if (line !== this.lastStreams) this.o.log((this.lastStreams = line));
      }
    }
    if (m.kind === "status") {
      const line = describe(m.status);
      if (line !== this.lastLine) this.o.log((this.lastLine = line));
      if (m.status.machine.includes(1)) this.totals.lastLayer = m.status.layer;
      void this.updateCamera(m.status);
    }
  }

  private async updateCamera(status: Status): Promise<void> {
    if (this.busy || this.stopping) return;
    const want = cameraWanted(this.o.mode, status);
    const open = this.camera?.running ?? false;
    // Failures are forgiven when a print ends, but a stuck slot is not.
    if (!want) this.failures = 0;
    if (want === open || (want && Date.now() < this.reopenAt)) return;
    this.busy = true;
    try {
      if (want) await this.openCamera();
      else await this.closeCamera("no longer needed");
    } catch (err) {
      this.o.log(`camera problem: ${(err as Error).message}`);
      this.reopenAt = Date.now() + (this.o.reopenDelayMs ?? 5_000);
    } finally {
      this.busy = false;
    }
  }

  private async openCamera(): Promise<void> {
    const max = this.o.maxReopens ?? 3;
    if (this.failures > max || this.gaveUp) return;

    // Never open on a guess: an extra viewer over the limit can jam the camera.
    const reply = this.connection.waitFor((m) => m.kind === "attributes", 5000);
    this.connection.send(CMD_ATTRIBUTES);
    const now = await reply;
    if (this.stopping) return;
    if (now?.kind !== "attributes" || now.streams === undefined || now.maxStreams === undefined) {
      this.reopenAt = Date.now() + 5_000;
      this.o.log("camera: waiting for the printer to report its camera slots");
      return;
    }
    if (this.slotsBeforeFailure !== undefined && now.streams > this.slotsBeforeFailure) {
      this.gaveUp = true;
      this.o.log("camera: the failed attempt left a slot in use, so it won't be tried again. If the count stays up, restart the printer when it is idle.");
      return;
    }
    if (now.streams >= now.maxStreams) {
      this.reopenAt = Date.now() + 5_000;
      if (!this.fullLogged) this.o.log("camera: all slots are in use, so it was not opened. Close other viewers.");
      this.fullLogged = true;
      return;
    }
    this.fullLogged = false;

    let url = this.o.camera.url;
    if (this.o.videoCommand) {
      const answer = this.connection.waitFor((m) => m.kind === "response" && m.cmd === CMD_VIDEO_STREAM, 5000);
      this.connection.send(CMD_VIDEO_STREAM, { Enable: 1 });
      const r = await answer;
      if (this.stopping) return;
      if (r?.kind !== "response" || r.ack !== 0) throw new Error(`printer did not enable the stream (Ack ${r?.kind === "response" ? r.ack : "missing"})`);
      if (r.videoUrl) url = sameHost(r.videoUrl, url);
    }

    const slotsBefore = now.streams;
    this.totals.cameraOpens++;
    this.o.log(`camera: opening (attempt ${this.failures + 1})`);
    const camera = new Camera({ ...this.o.camera, url });
    this.camera = camera;
    const openedAt = Date.now();
    camera.on("frames", () => {
      this.totals.firstFrameMs ??= camera.firstFrameMs;
      this.o.log("camera: frames arriving");
    });
    let lossReportedAt = 0;
    camera.on("lost", (count: number) => {
      if (Date.now() - lossReportedAt < 30_000) return;
      lossReportedAt = Date.now();
      this.o.log(`camera: ${count} video packets missed so far`);
    });
    // Kept in the log file, but not shown.
    camera.on("chatter", (text: string) => this.o.log("", { ffmpeg: text }));
    camera.on("gap", (ms: number) => this.o.log(`camera: no new frames for ${Math.round(ms / 1000)}s`));
    camera.on("warning", (text: string) => this.o.log(`ffmpeg: ${text}`));
    camera.on("slow-stop", async () => {
      this.o.log("camera: ffmpeg has not quit yet");
      if ((await this.o.confirmKill()) && camera.running) {
        this.totals.forcedKills++;
        this.o.log("camera: forced to stop at the operator's request; a slot may be stuck");
        camera.forceKill();
      }
    });
    camera.on("exit", (e: { code: number | null; expected: boolean }) => {
      this.totals.frames += camera.frames;
      this.totals.missedPackets += camera.missedPackets;
      this.totals.longestFrameGapMs = Math.max(this.totals.longestFrameGapMs, camera.longestGapMs);
      if (this.o.videoCommand && this.connection.isOpen) this.connection.send(CMD_VIDEO_STREAM, { Enable: 0 });
      if (e.expected) return this.o.log(`camera: closed cleanly after ${camera.frames} frames`);
      this.totals.cameraUnexpectedExits++;
      this.slotsBeforeFailure = camera.frames === 0 ? slotsBefore : undefined;
      // A drop after a long good run isn't part of a pattern of failures.
      this.failures = Date.now() - openedAt > 10 * 60_000 ? 1 : this.failures + 1;
      this.reopenAt = Date.now() + (this.o.reopenDelayMs ?? 5_000) * this.failures;
      this.o.log(`camera: ffmpeg ended by itself (code ${e.code}) after ${camera.frames} frames`);
      if (this.failures > max) this.o.log("camera: giving up after repeated failures, to protect the printer's camera slots");
    });
  }

  private async closeCamera(why: string): Promise<void> {
    if (!this.camera?.running) return;
    this.o.log(`camera: closing, ${why}`);
    await this.camera.stop();
  }
}

/** Use the printer's own stream address, but only if it points at the printer. */
export function sameHost(offered: string, expected: string): string {
  const text = offered.includes("://") ? offered : `rtsp://${offered}`;
  const a = new URL(text);
  if (a.protocol !== "rtsp:" || a.hostname !== new URL(expected).hostname) {
    throw new Error("the printer offered a stream address on a different host");
  }
  return text;
}

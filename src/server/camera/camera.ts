import type { ServerResponse } from "node:http";
import type { CameraBlocked, CameraState } from "../../shared/api.ts";
import type { PrinterSnapshot } from "../printers/driver.ts";
import { type CameraPorts, CameraStream } from "./ffmpeg.ts";
import { Viewers } from "./viewers.ts";

/** Opening the camera earlier in a print is said to jam it. */
const FIRST_SAFE_LAYER = 3;

export interface CameraTiming {
  /** How long the printer may need to count a stream that opened or closed. */
  settleMs: number;
  /** Without a picture for this long, viewers are told that it is waiting. */
  quietMs: number;
  /** The same for the first picture, which takes up to 10 seconds. */
  firstPictureMs: number;
  /** How long ffmpeg may take to stop when the service stops. */
  stopMs: number;
}

export const DEFAULT_TIMING: CameraTiming = {
  settleMs: 10_000,
  quietMs: 5_000,
  firstPictureMs: 20_000,
  // Docker waits 30 seconds before it ends the service by force.
  stopMs: 20_000,
};

export interface CameraOptions {
  command: string[];
  ports: CameraPorts | null;
  timing: CameraTiming;
  /** Asks the printer for its stream count now. */
  refresh: () => void;
  onChange: () => void;
  log: (message: string) => void;
}

export interface CameraView {
  state: CameraState;
  blocked: CameraBlocked | null;
  streams: { used: number | null; limit: number | null; others: number };
}

export class CameraError extends Error {
  readonly code = "camera_not_available";
}

const BLOCKED_MESSAGES: Record<CameraBlocked, string> = {
  checking: "The printer's camera is being checked. Try again in a moment.",
  ffmpeg_missing: "Install ffmpeg to see the camera, then restart ResinHelm.",
  first_layers: `The camera can be opened from layer ${FIRST_SAFE_LAYER}.`,
  printer_not_ready: "The printer is not ready.",
  streams_in_use:
    "All camera streams of the printer are in use. Close other programs that show the camera. If there are none, switch the printer off and on.",
};

/**
 * The camera of one printer. It opens a single stream, however many viewers
 * there are, and closes it when the last one leaves.
 *
 * The printer has only a few slots for streams, and one that isn't closed
 * properly stays in use until the printer is switched off. So this never opens
 * a stream again by itself after a failure, and ends ffmpeg by force only when
 * the printer has already forgotten the stream.
 */
export class Camera {
  private readonly options: CameraOptions;
  private readonly viewers = new Viewers(() => this.sync());
  private printer: PrinterSnapshot;
  private stream: CameraStream | undefined;
  /** Asked to stop. It can take long when the printer doesn't answer. */
  private closing = false;
  private latest: Buffer | undefined;
  private lastPictureAt = 0;
  private quiet = false;
  /** When our own stream last opened, showed its first picture or ended. */
  private changedAt = 0;
  /** Streams that the printer counts and that aren't ours. */
  private others = 0;
  /** A stream failed, and the printer hasn't told yet whether it left a slot. */
  private uncertain = false;
  private missing = false;
  private stopped = false;
  private watch: NodeJS.Timeout | undefined;
  private recount: NodeJS.Timeout | undefined;
  private onEnded: (() => void) | undefined;
  private stopping: Promise<void> | undefined;

  constructor(options: CameraOptions, printer: PrinterSnapshot) {
    this.options = options;
    this.printer = printer;
    this.count();
  }

  get view(): CameraView {
    const { used, limit } = this.printer.cameraStreams;
    return {
      state: this.state,
      blocked: this.stream === undefined ? this.blocked : null,
      streams: { used, limit, others: this.others },
    };
  }

  /** Call when ffmpeg can't be run. */
  setMissing(): void {
    this.missing = true;
    this.sync();
  }

  /** Call whenever something about the printer has changed. */
  update(printer: PrinterSnapshot): void {
    this.printer = printer;
    this.count();
    this.sync();
  }

  /** Takes over a response, or fails if the camera can't be shown now. */
  add(response: ServerResponse): void {
    const blocked = this.stream === undefined ? this.blocked : null;
    if (this.stopped || blocked !== null) {
      throw new CameraError(BLOCKED_MESSAGES[blocked ?? "printer_not_ready"]);
    }
    this.viewers.add(response, this.latest);
    this.sync();
  }

  /** Ends every viewer, and the stream. Waits until ffmpeg has stopped. */
  stop(): Promise<void> {
    this.stopping ??= this.end();
    return this.stopping;
  }

  private async end(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.recount);
    this.viewers.end();
    if (this.stream === undefined) return;
    const ended = new Promise<void>((resolve) => {
      this.onEnded = resolve;
    });
    this.sync();
    const force = setTimeout(() => {
      this.options.log("The camera didn't close. Its slot may stay in use.");
      this.stream?.kill();
    }, this.options.timing.stopMs);
    await ended;
    clearTimeout(force);
  }

  private get state(): CameraState {
    if (this.stream === undefined) {
      return this.viewers.count > 0 ? "waiting" : "off";
    }
    if (this.closing) return this.viewers.count > 0 ? "waiting" : "closing";
    if (this.quiet) return "waiting";
    return this.latest === undefined ? "starting" : "live";
  }

  /** Why a stream can't be opened now. */
  private get blocked(): CameraBlocked | null {
    const { state, layer, cameraStreams } = this.printer;
    if (this.missing) return "ffmpeg_missing";
    if (state === "offline" || state === "not_ready") {
      return "printer_not_ready";
    }
    if (this.uncertain) return "checking";
    const { limit } = cameraStreams;
    if (limit !== null && this.others >= limit) return "streams_in_use";
    switch (state) {
      case "checking_file":
      case "preparing":
      case "preheating":
        return "first_layers";
      case "printing":
      case "pausing":
      case "paused":
      case "stopping":
        return (layer ?? 0) < FIRST_SAFE_LAYER ? "first_layers" : null;
      default:
        return null;
    }
  }

  /** Opens or closes the stream, so that it fits the viewers. */
  private sync(): void {
    if (this.stream !== undefined) {
      if (this.viewers.count === 0) this.close();
    } else if (this.viewers.count > 0 && !this.stopped) {
      const { blocked } = this;
      if (blocked === null) this.open();
      // The others pass by themselves, for example when the printer restarts.
      else if (blocked === "streams_in_use" || blocked === "ffmpeg_missing") {
        this.viewers.end();
      }
    }
    this.options.onChange();
  }

  private open(): void {
    const { cameraUrl: url } = this.printer;
    if (url === null) return;
    const { command, ports } = this.options;
    this.closing = false;
    this.quiet = false;
    this.lastPictureAt = Date.now();
    this.stream = new CameraStream(command, url, ports, {
      onPicture: (jpeg) => this.show(jpeg),
      onEnd: (result) => this.ended(result),
    });
    this.changed();
    this.watch = setInterval(() => this.checkQuiet(), 250);
  }

  private close(): void {
    if (this.closing) return;
    this.closing = true;
    this.stream?.quit();
  }

  private show(jpeg: Buffer): void {
    const first = this.latest === undefined;
    this.latest = jpeg;
    this.lastPictureAt = Date.now();
    this.viewers.send(jpeg);
    if (first) this.changed();
    if (first || this.quiet) {
      this.quiet = false;
      this.options.onChange();
    }
  }

  private checkQuiet(): void {
    const { quietMs, firstPictureMs } = this.options.timing;
    const limit = this.latest === undefined ? firstPictureMs : quietMs;
    if (this.quiet || Date.now() - this.lastPictureAt < limit) return;
    this.quiet = true;
    this.options.onChange();
  }

  private ended(result: { missing: boolean; messages: string }): void {
    clearInterval(this.watch);
    const expected = this.closing;
    this.stream = undefined;
    this.closing = false;
    this.latest = undefined;
    this.quiet = false;
    if (result.missing) {
      this.missing = true;
    } else {
      this.changed();
      if (!expected) {
        this.uncertain = true;
        this.options.log(`The camera stopped: ${result.messages}`);
        this.viewers.end();
      }
    }
    this.onEnded?.();
    this.sync();
  }

  /** Our own stream changed, so the printer's last count is out of date. */
  private changed(): void {
    this.changedAt = Date.now();
    clearTimeout(this.recount);
    if (this.stopped) return;
    this.recount = setTimeout(
      () => this.options.refresh(),
      this.options.timing.settleMs + 100,
    );
  }

  /** Compares the printer's count with our own stream. */
  private count(): void {
    const { used, reportedAt } = this.printer.cameraStreams;
    if (reportedAt === null) return;
    const { settleMs, quietMs } = this.options.timing;
    if (reportedAt.getTime() < this.changedAt + settleMs) return;
    this.uncertain = false;
    this.others = Math.max(
      0,
      (used ?? 0) - (this.stream === undefined ? 0 : 1),
    );
    // The printer has restarted, and knows nothing of our stream. ffmpeg would
    // wait for it in vain. There is no slot left to lose.
    const silentMs = reportedAt.getTime() - this.lastPictureAt;
    if (used === 0 && this.latest !== undefined && silentMs >= quietMs) {
      this.closing = true;
      this.stream?.kill();
    }
  }
}

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

/**
 * How long ffmpeg waits for a printer that sends nothing. It can only give its
 * slot back while the printer answers, so it has to outlast a network problem.
 * See docs/CAMERA-SLOT-RESULTS.md.
 */
const TIMEOUT_SECONDS = 15 * 60;

/** Far above one picture. */
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const HEADERS_END = Buffer.from("\r\n\r\n");

export interface CameraPorts {
  first: number;
  last: number;
}

export interface StreamHandlers {
  onPicture(jpeg: Buffer): void;
  /** Called once, however it ended. `missing` means that it can't be run. */
  onEnd(result: { missing: boolean; messages: string }): void;
}

/** Reads one camera with ffmpeg, as a series of JPEG pictures. */
export class CameraStream {
  private readonly child: ChildProcessWithoutNullStreams;

  /** The command is the program, and arguments to put before ffmpeg's own. */
  constructor(
    command: string[],
    url: string,
    ports: CameraPorts | null,
    handlers: StreamHandlers,
  ) {
    const [program = "ffmpeg", ...first] = command;
    this.child = spawn(program, [...first, ...ffmpegArguments(url, ports)], {
      stdio: "pipe",
      windowsHide: true,
      // Its own process group, so that Ctrl+C in a terminal reaches only the
      // service, which then ends it properly. Windows would open a window.
      detached: process.platform !== "win32",
    });
    // It may have ended before "q" arrives.
    this.child.stdin.on("error", () => {});
    const reader = new PictureReader(handlers.onPicture);
    this.child.stdout.on("data", (data: Buffer) => reader.add(data));
    let messages = "";
    this.child.stderr.setEncoding("utf8").on("data", (text: string) => {
      messages = (messages + text).slice(-2_000);
    });
    let ended = false;
    const end = (missing: boolean) => {
      if (ended) return;
      ended = true;
      handlers.onEnd({ missing, messages: messages.trim() });
    };
    this.child.on("error", () => {
      if (this.child.pid === undefined) end(true);
    });
    this.child.on("close", () => end(false));
  }

  /**
   * Asks ffmpeg to stop, which gives the slot back to the printer. Not with a
   * signal: on Windows that ends it by force.
   */
  quit(): void {
    this.child.stdin.write("q");
  }

  /** Leaves the slot in use, unless the printer has already forgotten it. */
  kill(): void {
    this.child.kill("SIGKILL");
  }
}

function ffmpegArguments(url: string, ports: CameraPorts | null): string[] {
  return [
    ...["-hide_banner", "-nostats", "-loglevel", "warning"],
    // UDP only: the Saturn 4 Ultra 16K refuses TCP, and then keeps the slot.
    ...["-rtsp_transport", "udp"],
    ...(ports === null
      ? []
      : ["-min_port", `${ports.first}`, "-max_port", `${ports.last}`]),
    ...["-timeout", String(TIMEOUT_SECONDS * 1_000_000)],
    ...["-i", url, "-map", "0:v:0"],
    // Every second picture. The stream's own clock is wrong, so choosing by
    // time would not work.
    ...["-vf", "framestep=2", "-fps_mode", "passthrough"],
    ...["-q:v", "6", "-flush_packets", "1", "-f", "mpjpeg", "pipe:1"],
  ];
}

/** Checks whether ffmpeg can be run. */
export function isInstalled(command: string[]): Promise<boolean> {
  const [program = "ffmpeg", ...first] = command;
  return new Promise((resolve) => {
    const child = spawn(program, [...first, "-version"], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

/** Splits ffmpeg's output into pictures. Each comes with its length. */
export class PictureReader {
  private buffer = Buffer.alloc(0);
  private readonly onPicture: (jpeg: Buffer) => void;

  constructor(onPicture: (jpeg: Buffer) => void) {
    this.onPicture = onPicture;
  }

  add(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data]);
    for (;;) {
      const end = this.buffer.indexOf(HEADERS_END);
      if (end === -1) break;
      const headers = this.buffer.toString("latin1", 0, end);
      const start = end + HEADERS_END.length;
      const length = Number(/content-length: *(\d+)/i.exec(headers)?.[1] ?? 0);
      if (this.buffer.length < start + length) break;
      if (length > 0) {
        // A copy, so that the rest of the buffer isn't kept in memory.
        this.onPicture(
          Buffer.from(this.buffer.subarray(start, start + length)),
        );
      }
      this.buffer = this.buffer.subarray(start + length);
    }
    // Never seen, but it must not fill the memory.
    if (this.buffer.length > MAX_BUFFER_BYTES) this.buffer = Buffer.alloc(0);
  }
}

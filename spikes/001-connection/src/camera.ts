import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";

export interface CameraOptions {
  url: string;
  command?: string;
  /** Arguments placed before ffmpeg's own; used by the tests. */
  prefixArgs?: string[];
  /** How long ffmpeg waits for the printer before it gives up. */
  timeoutSeconds?: number;
  gapLimitMs?: number;
  slowStopMs?: number;
}

/** Expected when joining a stream partway through, or after a lost packet. */
const CHATTER = /^\[h264 @|^Last message repeated|max delay reached/;

/**
 * One camera viewer. Events: "frames" (first frame seen), "gap" (ms), "warning"
 * (text), "chatter" (routine ffmpeg text), "lost" (packets), "slow-stop", "exit" ({ code, signal, expected })
 *
 * The printer frees a camera slot only when the viewer says goodbye, so ffmpeg is
 * always asked to quit by sending "q". Signals are avoided because on Windows
 * Node can only end a process by force.
 */
export class Camera extends EventEmitter {
  frames = 0;
  longestGapMs = 0;
  missedPackets = 0;
  firstFrameMs: number | undefined;
  private readonly openedAt = Date.now();
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly gapLimitMs: number;
  private readonly slowStopMs: number;
  private lastFrameAt = Date.now();
  private inGap = false;
  private stopping = false;
  private exited = false;
  private readonly finished: Promise<void>;

  constructor(o: CameraOptions) {
    super();
    this.gapLimitMs = o.gapLimitMs ?? 30_000;
    this.slowStopMs = o.slowStopMs ?? 10_000;
    this.child = spawn(
      o.command ?? "ffmpeg",
      [
        ...(o.prefixArgs ?? []),
        "-hide_banner", "-loglevel", "warning", "-nostats",
        // UDP only. A Saturn 4 Ultra 16K (V1.5.9) refuses TCP, and each refused
        // attempt left a camera slot stuck until the printer was restarted.
        "-rtsp_transport", "udp",
        "-timeout", String((o.timeoutSeconds ?? 15) * 1_000_000), // microseconds
        "-i", o.url,
        "-map", "0:v:0", "-c", "copy",
        // One line of text per frame, without decoding. ffmpeg's own progress
        // report leaves out the frame count when it isn't decoding.
        "-flush_packets", "1", "-f", "framecrc", "pipe:1",
      ],
      // Its own process group on Linux and macOS, so Ctrl+C reaches only this
      // program, which then stops ffmpeg in the right order.
      { stdio: "pipe", detached: process.platform !== "win32", windowsHide: true },
    );
    const gapTimer = setInterval(() => this.checkGap(), Math.min(1000, this.gapLimitMs / 4));
    this.child.stdin.on("error", () => {}); // it may exit before "q" arrives
    let buffer = "";
    this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) if (/^\d+,/.test(line)) this.onFrame();
    });
    let errors = "";
    this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errors += chunk;
      const lines = errors.split(/\r?\n/);
      errors = lines.pop() ?? "";
      for (const line of lines) this.onText(line.trim());
    });
    this.child.stderr.on("end", () => this.onText(errors.trim()));
    this.finished = new Promise((resolve) => {
      const finish = (code: number | null, signal: string | null) => {
        if (this.exited) return;
        this.exited = true;
        clearInterval(gapTimer);
        resolve();
        this.emit("exit", { code, signal, expected: this.stopping });
      };
      this.child.on("error", (err) => {
        this.emit("warning", `could not run ffmpeg: ${err.message}`);
        if (this.child.pid === undefined) finish(null, null);
      });
      this.child.on("close", finish);
    });
  }

  get running(): boolean {
    return !this.exited;
  }

  /** Ask ffmpeg to quit and wait for it, however long that takes. */
  async stop(): Promise<void> {
    if (!this.exited && !this.stopping) {
      this.stopping = true;
      this.child.stdin.write("q");
      const slow = setTimeout(() => this.emit("slow-stop"), this.slowStopMs);
      this.finished.then(() => clearTimeout(slow));
    }
    await this.finished;
  }

  /** Only for when the operator has agreed: this can leave a camera slot stuck. */
  forceKill(): void {
    this.child.kill("SIGKILL");
  }

  private onText(line: string): void {
    if (!line) return;
    const missed = /RTP: missed (\d+) packets/.exec(line);
    if (missed) {
      this.missedPackets += Number(missed[1]);
      this.emit("lost", this.missedPackets);
    }
    this.emit(missed || CHATTER.test(line) ? "chatter" : "warning", line);
  }

  private onFrame(): void {
    this.firstFrameMs ??= Date.now() - this.openedAt;
    if (this.frames === 0) this.emit("frames");
    else this.longestGapMs = Math.max(this.longestGapMs, Date.now() - this.lastFrameAt);
    this.frames++;
    this.lastFrameAt = Date.now();
    this.inGap = false;
  }

  private checkGap(): void {
    const gap = Date.now() - this.lastFrameAt;
    if (this.frames > 0) this.longestGapMs = Math.max(this.longestGapMs, gap);
    if (gap > this.gapLimitMs && !this.inGap && !this.stopping) {
      this.inGap = true;
      this.emit("gap", gap);
    }
  }
}

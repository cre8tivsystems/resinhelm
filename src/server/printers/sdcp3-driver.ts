import { WebSocket } from "ws";
import {
  emptySnapshot,
  type PrinterDriver,
  type PrinterSnapshot,
} from "./driver.ts";
import {
  ATTRIBUTES,
  buildRequest,
  parseMessage,
  STATUS,
} from "./sdcp3-protocol.ts";

export interface Sdcp3Options {
  host: string;
  port?: number;
  cameraPort?: number;
  /**
   * Learned from the printer's first message when left out. When given, a
   * printer with another ID counts as no answer.
   */
  mainboardId?: string;
  timing?: Partial<Timing>;
}

export interface Timing {
  statusEveryMs: number;
  attributesEveryMs: number;
  connectTimeoutMs: number;
  /** A connection without a valid status for this long is replaced. */
  silenceLimitMs: number;
  retryMinMs: number;
  retryMaxMs: number;
}

const DEFAULT_TIMING: Timing = {
  statusEveryMs: 10_000,
  attributesEveryMs: 30_000,
  connectTimeoutMs: 10_000,
  silenceLimitMs: 45_000,
  retryMinMs: 1_000,
  retryMaxMs: 30_000,
};

/** Far above any status or attributes message. */
const MAX_MESSAGE_BYTES = 1024 * 1024;

/** How long to wait after a number of failures in a row. Doubles up to a limit. */
export function retryDelay(
  failures: number,
  { retryMinMs, retryMaxMs }: Pick<Timing, "retryMinMs" | "retryMaxMs">,
): number {
  return Math.min(retryMaxMs, retryMinMs * 2 ** failures);
}

/** Reads one SDCP 3 printer, over one connection that it keeps alive. */
export class Sdcp3Driver implements PrinterDriver {
  private readonly url: string;
  private readonly cameraUrl: string;
  private readonly timing: Timing;
  private readonly listeners = new Set<(snapshot: PrinterSnapshot) => void>();
  private current: PrinterSnapshot;
  private running = false;
  private socket: WebSocket | undefined;
  private failures = 0;
  private polls: NodeJS.Timeout[] = [];
  /** Gives up on a connection attempt, or on a connection that went silent. */
  private watchdog: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;

  constructor(options: Sdcp3Options) {
    this.url = `ws://${options.host}:${options.port ?? 3030}/websocket`;
    this.cameraUrl = `rtsp://${options.host}:${options.cameraPort ?? 554}/video`;
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    this.current = {
      ...emptySnapshot(),
      mainboardId: options.mainboardId ?? null,
    };
  }

  get snapshot(): PrinterSnapshot {
    return this.current;
  }

  onUpdate(listener: (snapshot: PrinterSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.retry);
    this.disconnect();
  }

  refresh(): void {
    this.requestAll();
  }

  private connect(): void {
    const socket = new WebSocket(this.url, {
      perMessageDeflate: false,
      maxPayload: MAX_MESSAGE_BYTES,
    });
    this.socket = socket;
    // A printer that is switched off may never answer.
    this.watch(socket, this.timing.connectTimeoutMs);
    socket.on("open", () => {
      if (this.socket !== socket) return;
      this.watch(socket, this.timing.silenceLimitMs);
      this.requestAll();
      this.polls = [
        setInterval(() => this.request(STATUS), this.timing.statusEveryMs),
        setInterval(
          () => this.request(ATTRIBUTES),
          this.timing.attributesEveryMs,
        ),
      ];
    });
    socket.on("message", (data) => {
      if (this.socket === socket) this.receive(socket, String(data));
    });
    socket.on("error", () => this.lost(socket));
    socket.on("close", () => this.lost(socket));
  }

  private receive(socket: WebSocket, text: string): void {
    const message = parseMessage(text);
    if (message.kind === "other") return;
    if (
      message.mainboardId !== null &&
      this.current.mainboardId !== null &&
      message.mainboardId !== this.current.mainboardId
    ) {
      // Another printer has this address now.
      this.lost(socket);
      return;
    }

    const mainboardId = this.current.mainboardId ?? message.mainboardId;
    const learnedId = this.current.mainboardId === null && mainboardId !== null;
    if (message.kind === "status") {
      this.failures = 0;
      this.watch(socket, this.timing.silenceLimitMs);
      const { releaseFilmUsed, ...status } = message.update;
      this.update({
        ...status,
        mainboardId,
        lastUpdated: new Date(),
        releaseFilm: { ...this.current.releaseFilm, used: releaseFilmUsed },
      });
    } else {
      const {
        releaseFilmLimit,
        hasCamera,
        cameraStreamsUsed,
        cameraStreamLimit,
        ...attributes
      } = message.update;
      this.update({
        ...attributes,
        mainboardId,
        releaseFilm: { ...this.current.releaseFilm, limit: releaseFilmLimit },
        cameraUrl: hasCamera ? this.cameraUrl : null,
        cameraStreams: {
          used: cameraStreamsUsed,
          limit: cameraStreamLimit,
          reportedAt: new Date(),
        },
      });
    }
    // Requests sent before the ID was known may have been ignored.
    if (learnedId) this.requestAll();
  }

  private lost(socket: WebSocket): void {
    if (this.socket !== socket) return;
    // Before disconnect(), which tells listeners: one may call stop(), and that
    // has to cancel this.
    this.retry = setTimeout(
      () => this.connect(),
      retryDelay(this.failures, this.timing),
    );
    this.failures++;
    this.disconnect();
  }

  private disconnect(): void {
    const socket = this.socket;
    this.socket = undefined;
    clearTimeout(this.watchdog);
    for (const poll of this.polls) clearInterval(poll);
    this.polls = [];
    // Not close(): that waits for an answer, which a frozen printer never sends.
    socket?.terminate();
    if (this.current.state !== "offline") this.update({ state: "offline" });
  }

  private watch(socket: WebSocket, limitMs: number): void {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.lost(socket), limitMs);
  }

  private requestAll(): void {
    this.request(ATTRIBUTES);
    this.request(STATUS);
  }

  private request(command: number): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(buildRequest(command, this.current.mainboardId ?? ""));
  }

  private update(changes: Partial<PrinterSnapshot>): void {
    this.current = { ...this.current, ...changes };
    for (const listener of this.listeners) listener(this.current);
  }
}

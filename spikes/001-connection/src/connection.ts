import { EventEmitter } from "node:events";
import { buildRequest, CMD_ATTRIBUTES, CMD_STATUS, parseMessage, type Json, type Message } from "./sdcp.ts";

export interface ConnectionOptions {
  url: string;
  mainboardId?: string;
  connectionId?: string;
  statusEveryMs?: number;
  attributesEveryMs?: number;
  silenceLimitMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
}

/**
 * One connection to a printer that keeps itself alive.
 * Events: "open", "closed" (reason), "raw" (parsed JSON), "message" (Message)
 */
export class Connection extends EventEmitter {
  readonly stats = { opened: 0, dropped: 0, forced: 0, longestSilenceMs: 0 };
  private readonly o: Required<ConnectionOptions>;
  private mainboardId: string;
  private ws: WebSocket | undefined;
  private timers: NodeJS.Timeout[] = [];
  private retryTimer: NodeJS.Timeout | undefined;
  private retryMs: number;
  private lastMessage = 0;
  private stopped = false;

  constructor(options: ConnectionOptions) {
    super();
    this.o = {
      mainboardId: "",
      connectionId: "",
      statusEveryMs: 10_000,
      attributesEveryMs: 30_000,
      silenceLimitMs: 45_000,
      retryMinMs: 1_000,
      retryMaxMs: 30_000,
      ...options,
    };
    this.mainboardId = this.o.mainboardId;
    this.retryMs = this.o.retryMinMs;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  start(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.o.url);
    this.ws = ws;
    // A printer that is switched off may never answer, so don't wait forever.
    const connectTimer = setTimeout(() => this.drop(ws, "connection attempt timed out"), 10_000);
    ws.onopen = () => {
      if (this.ws !== ws) return ws.close();
      clearTimeout(connectTimer);
      this.stats.opened++;
      this.lastMessage = Date.now();
      this.emit("open");
      this.send(CMD_ATTRIBUTES);
      this.send(CMD_STATUS);
      this.timers = [
        setInterval(() => this.send(CMD_STATUS), this.o.statusEveryMs),
        setInterval(() => this.send(CMD_ATTRIBUTES), this.o.attributesEveryMs),
        setInterval(() => {
          this.noteSilence();
          if (Date.now() - this.lastMessage > this.o.silenceLimitMs) {
            this.stats.forced++;
            this.drop(ws, `nothing received for ${Math.round(this.o.silenceLimitMs / 1000)}s`);
          }
        }, Math.min(1000, this.o.silenceLimitMs / 4)),
      ];
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.noteSilence();
      this.lastMessage = Date.now();
      let raw: unknown;
      try {
        raw = JSON.parse(String(event.data));
      } catch {
        this.emit("raw", { unparsed: String(event.data) });
        return;
      }
      this.retryMs = this.o.retryMinMs;
      this.emit("raw", raw);
      const message: Message = parseMessage(raw);
      if (!this.mainboardId && message.mainboardId) {
        this.mainboardId = message.mainboardId;
        this.send(CMD_ATTRIBUTES);
        this.send(CMD_STATUS);
      }
      this.emit("message", message);
    };
    ws.onerror = () => {
      clearTimeout(connectTimer);
      this.drop(ws, "connection error");
    };
    ws.onclose = (event) => {
      clearTimeout(connectTimer);
      this.drop(ws, `closed (${event.code})`);
    };
  }

  /** Returns false when there is no open connection to send on. */
  send(cmd: number, data: Json = {}): boolean {
    const request = buildRequest(cmd, data, this.mainboardId, this.o.connectionId);
    if (!this.isOpen) return false;
    this.ws?.send(request);
    return true;
  }

  /** Resolves with the first matching message, or undefined after the timeout. */
  waitFor(match: (m: Message) => boolean, timeoutMs: number): Promise<Message | undefined> {
    return new Promise((resolve) => {
      const done = (m?: Message) => {
        clearTimeout(timer);
        this.off("message", check);
        resolve(m);
      };
      const check = (m: Message) => match(m) && done(m);
      const timer = setTimeout(done, timeoutMs);
      this.on("message", check);
    });
  }

  close(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.timers.forEach(clearInterval);
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
  }

  private noteSilence(): void {
    this.stats.longestSilenceMs = Math.max(this.stats.longestSilenceMs, Date.now() - this.lastMessage);
  }

  private drop(ws: WebSocket, reason: string): void {
    if (this.ws !== ws || this.stopped) return;
    const wasOpen = this.timers.length > 0;
    this.ws = undefined;
    this.timers.forEach(clearInterval);
    this.timers = [];
    ws.close();
    if (wasOpen) this.stats.dropped++;
    this.emit("closed", reason, this.retryMs);
    this.retryTimer = setTimeout(() => this.start(), this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, this.o.retryMaxMs);
  }
}

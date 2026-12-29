import type { ServerResponse } from "node:http";

export interface LiveUpdatesOptions {
  /** The current state, as text without line breaks. */
  read: () => string;
  /** Changes within this time are sent together. */
  gatherMs?: number;
  keepAliveMs?: number;
}

interface Client {
  response: ServerResponse;
  /** Its connection is full, so nothing is sent until it has caught up. */
  full: boolean;
  /** It missed an update while it was full. */
  behind: boolean;
}

/**
 * Sends the state to browsers as server-sent events. Every event holds the
 * whole state, starting with the current one. So a client that reconnects, or
 * is too slow for some events, still ends up with everything.
 */
export class LiveUpdates {
  private readonly options: Required<LiveUpdatesOptions>;
  private readonly clients = new Set<Client>();
  private gathering: NodeJS.Timeout | undefined;
  private keepAlive: NodeJS.Timeout | undefined;

  constructor(options: LiveUpdatesOptions) {
    this.options = { gatherMs: 100, keepAliveMs: 15_000, ...options };
  }

  /** Takes over a response until the client leaves. */
  add(response: ServerResponse): void {
    // Read first: if this fails, nothing has been sent yet.
    const first = this.event();
    // It has left already, and would never tell again.
    if (response.destroyed) return;
    const client: Client = { response, full: false, behind: false };
    this.clients.add(client);
    response.on("close", () => this.remove(client));
    // A write can fail just before the close.
    response.on("error", () => this.remove(client));
    response.on("drain", () => {
      client.full = false;
      if (!client.behind) return;
      client.behind = false;
      this.write(client, this.event());
    });
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    this.write(client, first);
    // Shows a broken connection, which otherwise goes unnoticed.
    this.keepAlive ??= setInterval(() => {
      for (const each of this.clients) {
        if (!each.full) this.write(each, ": still here\n\n");
      }
    }, this.options.keepAliveMs);
  }

  /** Call after every change. */
  changed(): void {
    if (this.clients.size === 0) return;
    this.gathering ??= setTimeout(() => {
      this.gathering = undefined;
      const event = this.event();
      for (const client of this.clients) {
        if (client.full) client.behind = true;
        else this.write(client, event);
      }
    }, this.options.gatherMs);
  }

  /** Ends every connection, so that the service can stop. */
  close(): void {
    for (const client of [...this.clients]) {
      this.remove(client);
      client.response.end();
      // A client that reads nothing would keep the service from stopping.
      if (client.full) client.response.destroy();
    }
  }

  private event(): string {
    return `event: printers\ndata: ${this.options.read()}\n\n`;
  }

  private write(client: Client, text: string): void {
    client.full = !client.response.write(text);
  }

  private remove(client: Client): void {
    this.clients.delete(client);
    if (this.clients.size > 0) return;
    clearTimeout(this.gathering);
    clearInterval(this.keepAlive);
    this.gathering = undefined;
    this.keepAlive = undefined;
  }
}

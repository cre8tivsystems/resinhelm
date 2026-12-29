import type { ServerResponse } from "node:http";

const BOUNDARY = "picture";

interface Viewer {
  response: ServerResponse;
  /** Its connection is full, so it misses pictures until it has caught up. */
  full: boolean;
}

/** Sends the same pictures to several browsers, as one never-ending answer. */
export class Viewers {
  private readonly viewers = new Set<Viewer>();
  private readonly onEmpty: () => void;

  /** Calls the function when the last one has left by itself. */
  constructor(onEmpty: () => void) {
    this.onEmpty = onEmpty;
  }

  get count(): number {
    return this.viewers.size;
  }

  /** Takes over a response until the viewer leaves. */
  add(response: ServerResponse, latest: Buffer | undefined): void {
    // It has left already, and would never tell again.
    if (response.destroyed) return;
    const viewer: Viewer = { response, full: false };
    this.viewers.add(viewer);
    const leave = () => {
      if (this.viewers.delete(viewer) && this.count === 0) this.onEmpty();
    };
    response.on("close", leave);
    // A write can fail just before the close.
    response.on("error", leave);
    response.on("drain", () => {
      viewer.full = false;
    });
    response.writeHead(200, {
      "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
    response.write(`--${BOUNDARY}\r\n`);
    if (latest !== undefined) send(viewer, latest);
  }

  send(jpeg: Buffer): void {
    for (const viewer of this.viewers) {
      if (!viewer.full) send(viewer, jpeg);
    }
  }

  /** Ends every connection. */
  end(): void {
    const all = [...this.viewers];
    this.viewers.clear();
    for (const { response, full } of all) {
      response.end();
      // One that reads nothing would keep the service from stopping.
      if (full) response.destroy();
    }
  }
}

function send(viewer: Viewer, jpeg: Buffer): void {
  const { response } = viewer;
  response.cork();
  response.write(
    `Content-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
  );
  response.write(jpeg);
  // With the next boundary, because browsers show a picture only after that.
  viewer.full = !response.write(`\r\n--${BOUNDARY}\r\n`);
  response.uncork();
}

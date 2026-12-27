import { once } from "node:events";
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { fileURLToPath } from "node:url";

/** The real port needs special rights on Linux. */
export const SIMULATED_CAMERA_PORT = 10554;

/** Runs the stand-in for ffmpeg, which can read a simulated camera. */
export const SIMULATED_FFMPEG = [
  process.execPath,
  "--disable-warning=ExperimentalWarning",
  fileURLToPath(new URL("./fake-ffmpeg.ts", import.meta.url)),
];

const PICTURE_EVERY_MS = 50;

/**
 * The camera of a simulated printer. It doesn't speak RTSP, only lines of text
 * with the same meaning, but it treats its slots like the real one: a viewer
 * that leaves without TEARDOWN keeps its slot until the printer is switched off.
 */
export class SimulatedCamera {
  readonly limit = 2;
  /** Slots in use. Tests can set it, for example for another program. */
  used = 0;
  /** How many streams were opened since it was created. */
  opened = 0;
  /** Set to true to send nothing, as during a network problem. */
  silent = false;
  port: number;
  private readonly onChange: () => void;
  private readonly sockets = new Set<Socket>();
  private server: Server | undefined;

  constructor(port: number, onChange: () => void) {
    this.port = port;
    this.onChange = onChange;
  }

  async start(): Promise<void> {
    const server = createServer((socket) => this.accept(socket));
    server.listen(this.port, "127.0.0.1");
    await once(server, "listening");
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
  }

  /** Switches it off, which frees every slot. */
  async stop(): Promise<void> {
    if (this.server === undefined) return;
    const closed = once(this.server, "close");
    this.server.close();
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    await closed;
    this.used = 0;
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    let playing: NodeJS.Timeout | undefined;
    let leaving = false;
    const turn = () => {
      // As in a real network problem, a goodbye arrives when it is over.
      if (this.silent) return;
      if (!leaving) {
        socket.write("PICTURE\n");
        return;
      }
      clearInterval(playing);
      this.used--;
      socket.end("BYE\n");
      this.onChange();
    };
    socket.on("error", () => {});
    socket.on("close", () => {
      clearInterval(playing);
      this.sockets.delete(socket);
    });
    socket.on("data", (data) => {
      const text = String(data);
      if (text.includes("PLAY") && playing === undefined) {
        if (this.used >= this.limit) {
          socket.end("REFUSED\n");
          return;
        }
        this.used++;
        this.opened++;
        playing = setInterval(turn, PICTURE_EVERY_MS);
        this.onChange();
      }
      if (text.includes("TEARDOWN")) leaving = true;
    });
  }
}

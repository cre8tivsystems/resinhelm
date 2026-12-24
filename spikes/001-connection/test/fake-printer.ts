import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket as Client } from "ws";

export const ID = "abcdef0123456789";

/** Speaks just enough SDCP and RTSP to stand in for a printer. */
export class FakePrinter {
  received: { cmd: number; data: Record<string, unknown> }[] = [];
  slots = 0;
  maxSlots = 2;
  teardowns = 0;
  silent = false;
  machine = 0;
  print = 0;
  layer = 0;
  private wss: WebSocketServer | undefined;
  private rtsp: Server | undefined;
  private feeds = new Set<ChildProcess>();
  private sockets = new Set<Socket>();
  wsPort = 0;
  rtspPort = 0;

  async start(): Promise<void> {
    await this.startWs();
    this.rtsp = createServer((s) => this.serveCamera(s));
    await new Promise<void>((r) => this.rtsp!.listen(0, "127.0.0.1", r));
    this.rtspPort = (this.rtsp.address() as AddressInfo).port;
  }

  async startWs(): Promise<void> {
    this.wss = new WebSocketServer({ host: "127.0.0.1", port: this.wsPort });
    await new Promise((r) => this.wss!.once("listening", r));
    this.wsPort = (this.wss.address() as AddressInfo).port;
    this.wss.on("connection", (c) => c.on("message", (m) => this.answer(c, JSON.parse(String(m)))));
  }

  async stopWs(): Promise<void> {
    for (const c of this.wss?.clients ?? []) c.terminate();
    await new Promise((r) => this.wss!.close(r));
  }

  async stop(): Promise<void> {
    await this.stopWs();
    for (const f of this.feeds) f.kill("SIGKILL");
    for (const s of this.sockets) s.destroy();
    await new Promise((r) => this.rtsp!.close(r));
  }

  get wsUrl() { return `ws://127.0.0.1:${this.wsPort}/websocket`; }
  get cameraUrl() { return `rtsp://127.0.0.1:${this.rtspPort}/video`; }

  private answer(c: Client, m: { Data: { Cmd: number; Data: Record<string, unknown> } }): void {
    const { Cmd: cmd, Data: data } = m.Data;
    this.received.push({ cmd, data });
    if (this.silent) return;
    const push = (o: object) => c.send(JSON.stringify(o));
    if (cmd === 0) push({ Topic: `sdcp/status/${ID}`, MainboardID: ID, TimeStamp: 1_766_000_000, Status: { CurrentStatus: [this.machine], PrintInfo: { Status: this.print, CurrentLayer: this.layer, TotalLayer: 100, Filename: "private client part.goo", ErrorNumber: 0 } } });
    if (cmd === 1) push({ Topic: `sdcp/attributes/${ID}`, MainboardID: ID, Attributes: { FirmwareVersion: "V1.5.6", MainboardIP: "192.0.2.10", NumberOfVideoStreamConnected: this.slots, MaximumVideoStreamAllowed: this.maxSlots } });
    push({ Topic: `sdcp/response/${ID}`, Data: { Cmd: cmd, MainboardID: ID, Data: { Ack: 0, ...(cmd === 386 ? { VideoUrl: this.cameraUrl } : {}) } } });
  }

  /** A slot is freed only by TEARDOWN, as reported for the real printer. */
  private serveCamera(s: Socket): void {
    this.sockets.add(s);
    s.on("close", () => this.sockets.delete(s));
    s.on("error", () => {});
    let clientPort = 0;
    let feed: ChildProcess | undefined;
    let buffer = "";
    s.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\r\n\r\n")) >= 0) {
        const request = buffer.slice(0, end);
        buffer = buffer.slice(end + 4);
        const method = request.split(" ")[0];
        const cseq = /CSeq:\s*(\d+)/i.exec(request)?.[1] ?? "0";
        const reply = (headers = "", body = "") => s.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\n${headers}${body ? `Content-Length: ${body.length}\r\n` : ""}\r\n${body}`);
        if (method === "OPTIONS") reply("Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n");
        else if (method === "DESCRIBE") {
          reply("Content-Type: application/sdp\r\n", "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=fake\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\nm=video 0 RTP/AVP 26\r\na=control:track0\r\n");
        } else if (method === "SETUP") {
          clientPort = Number(/client_port=(\d+)/.exec(request)?.[1]);
          reply(`Transport: RTP/AVP/UDP;unicast;client_port=${clientPort}-${clientPort + 1};server_port=39000-39001\r\nSession: 1\r\n`);
        } else if (method === "PLAY") {
          this.slots++;
          reply("Session: 1\r\n");
          feed = spawn("ffmpeg", ["-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10", "-pix_fmt", "yuvj420p", "-c:v", "mjpeg", "-huffman", "0", "-force_duplicated_matrix", "1", "-f", "rtp", `rtp://127.0.0.1:${clientPort}`], { stdio: "ignore" });
          this.feeds.add(feed);
        } else if (method === "TEARDOWN") {
          this.teardowns++;
          this.slots--;
          feed?.kill("SIGKILL");
          reply();
        }
      }
    });
  }
}

export async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

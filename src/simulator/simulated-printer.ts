import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { type WebSocket, WebSocketServer } from "ws";
import { SimulatedCamera } from "./simulated-camera.ts";

/** SDCP codes the simulator plays. The driver keeps its own list. */
const IDLE = 0;
const PRINTING = 1;
const SELF_CHECK = 4;

export interface SimulatorOptions {
  /** 0 picks a free port. */
  port?: number;
  /** For discovery requests. 0 picks a free port. */
  discoveryPort?: number;
  /** 0 picks a free port. */
  cameraPort?: number;
  mainboardId?: string;
  name?: string;
}

/** Values that change while the printer runs. */
export interface SimulatedStatus {
  machine: number;
  print: number;
  layer: number;
  totalLayers: number;
  elapsedMs: number;
  estimatedMs: number;
  tank: number;
  heatStatus: number;
  error: number;
  fileName: string;
}

const AT_REST: SimulatedStatus = {
  machine: IDLE,
  print: 0,
  layer: 0,
  totalLayers: 0,
  elapsedMs: 0,
  estimatedMs: 0,
  tank: 33,
  heatStatus: 0,
  error: 0,
  fileName: "",
};

function readSample(name: string) {
  return JSON.parse(
    readFileSync(new URL(`./samples/${name}.json`, import.meta.url), "utf8"),
  );
}

/** Stands in for an SDCP 3 printer, using messages recorded from a real one. */
export class SimulatedPrinter {
  /** Every command received, in order. */
  readonly commands: unknown[] = [];
  /** How many connections were accepted since it was created. */
  connections = 0;
  port: number;
  discoveryPort: number;
  /** The sender of every discovery request, in order. */
  readonly discoveryRequests: string[] = [];
  /** How many discovery requests get no reply at first. */
  ignoreDiscovery = 0;
  /** Set to false to accept connections without ever answering. */
  answering = true;
  /** Set to false to report no camera. */
  hasCamera = true;
  readonly mainboardId: string;
  readonly name: string;
  readonly camera: SimulatedCamera;
  private readonly statusSample = readSample("status-0-0");
  private readonly attributesSample = readSample("attributes");
  private status: SimulatedStatus = AT_REST;
  private server: WebSocketServer | undefined;
  private discovery: Socket | undefined;
  private readonly muted = new WeakSet<WebSocket>();

  constructor(options: SimulatorOptions = {}) {
    this.port = options.port ?? 0;
    this.discoveryPort = options.discoveryPort ?? 0;
    this.mainboardId = options.mainboardId ?? "0000000000000000";
    this.name = options.name ?? "Simulated printer";
    this.camera = new SimulatedCamera(options.cameraPort ?? 0, () =>
      this.sendAttributes(),
    );
  }

  /** How many connections are open now. */
  get openConnections(): number {
    return this.server?.clients.size ?? 0;
  }
  /** Switches the printer on. The ports stay the same after a power cycle. */
  async start(): Promise<void> {
    const server = new WebSocketServer({
      host: "127.0.0.1",
      port: this.port,
      path: "/websocket",
    });
    await once(server, "listening");
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
    server.on("connection", (client) => {
      this.connections++;
      client.on("message", (data) => this.answer(client, String(data)));
    });
    await this.startDiscovery();
    await this.camera.start();
  }

  /** Switches the printer off, dropping every connection. */
  async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) return;
    this.server = undefined;
    this.discovery?.close();
    this.discovery = undefined;
    const closed = once(server, "close");
    server.close();
    for (const client of server.clients) client.terminate();
    await closed;
    await this.camera.stop();
  }

  /** Changes the status and tells every client, as a real printer does. */
  set(changes: Partial<SimulatedStatus>): void {
    this.status = { ...this.status, ...changes };
    this.sendToAll(JSON.stringify(this.statusMessage()));
  }

  /** Tells every client how many camera slots are in use, among other things. */
  sendAttributes(): void {
    this.sendToAll(JSON.stringify(this.attributesMessage()));
  }

  /** Sends any text to every client. */
  sendToAll(text: string): void {
    for (const client of this.server?.clients ?? []) {
      if (!this.muted.has(client)) client.send(text);
    }
  }

  /** Leaves the current connections open but never answers on them again. */
  goSilent(): void {
    for (const client of this.server?.clients ?? []) this.muted.add(client);
  }

  /** Plays a whole print, from the file check to the finish. */
  async playPrint({ layers = 5, stepMs = 1_000 } = {}): Promise<void> {
    const step = async (changes: Partial<SimulatedStatus>) => {
      this.set(changes);
      await sleep(stepMs);
    };
    await step({
      ...AT_REST,
      machine: PRINTING,
      print: 10,
      fileName: "simulated.goo",
    });
    // The real printer has not been recorded while cold, so this is a guess.
    await step({ print: 1, totalLayers: layers, tank: 22, heatStatus: 1 });
    await step({ tank: 33, heatStatus: 0 });
    // Lowering, exposing and lifting. The first layer is reported as layer 0.
    const estimatedMs = layers * 3 * stepMs;
    for (let layer = 0; layer < layers; layer++) {
      for (const [index, print] of [2, 3, 4].entries()) {
        const elapsedMs = (layer * 3 + index) * stepMs;
        await step({ print, layer, elapsedMs, estimatedMs });
      }
    }
    this.set({ layer: layers, elapsedMs: estimatedMs });
    await this.playFinish({ stepMs });
  }

  /** Plays a normal finish: "stopping", then "complete". */
  async playFinish({ stepMs = 1_000 } = {}): Promise<void> {
    this.set({ machine: PRINTING, print: 7 });
    await sleep(stepMs);
    this.set({ machine: IDLE, print: 9 });
  }

  /** Switches off and on again. Self-check comes first, then idle. */
  async playPowerCycle({ offMs = 5_000, selfCheckMs = 5_000 } = {}) {
    await this.stop();
    await sleep(offMs);
    this.status = { ...AT_REST, machine: SELF_CHECK };
    await this.start();
    await sleep(selfCheckMs);
    this.set({ machine: IDLE });
  }

  private async startDiscovery(): Promise<void> {
    const socket = createSocket("udp4");
    socket.on("message", (data, { address, port }) => {
      if (String(data) !== "M99999") return;
      this.discoveryRequests.push(`${address}:${port}`);
      if (this.discoveryRequests.length <= this.ignoreDiscovery) return;
      socket.send(JSON.stringify(this.discoveryMessage()), port, address);
    });
    socket.bind(this.discoveryPort, "127.0.0.1");
    await once(socket, "listening");
    this.discovery = socket;
    this.discoveryPort = socket.address().port;
  }

  private discoveryMessage() {
    const { MachineName, FirmwareVersion, ProtocolVersion } =
      this.attributesSample.Attributes;
    return {
      Id: "",
      Data: {
        Name: this.name,
        MachineName,
        FirmwareVersion,
        ProtocolVersion,
        MainboardIP: "127.0.0.1",
        MainboardID: this.mainboardId,
      },
    };
  }

  private answer(client: WebSocket, text: string): void {
    const command: unknown = JSON.parse(text)?.Data?.Cmd;
    this.commands.push(command);
    if (!this.answering || this.muted.has(client)) return;
    if (command === 0) client.send(JSON.stringify(this.statusMessage()));
    if (command === 1) client.send(JSON.stringify(this.attributesMessage()));
  }

  private envelope(kind: "status" | "attributes") {
    return {
      MainboardID: this.mainboardId,
      TimeStamp: Math.floor(Date.now() / 1000),
      Topic: `sdcp/${kind}/${this.mainboardId}`,
    };
  }

  private statusMessage() {
    const { Status: sample } = this.statusSample;
    const s = this.status;
    return {
      Status: {
        ...sample,
        CurrentStatus: [s.machine],
        HeatStatus: s.heatStatus,
        TempOfTank: s.tank,
        PrintInfo: {
          ...sample.PrintInfo,
          Status: s.print,
          CurrentLayer: s.layer,
          TotalLayer: s.totalLayers,
          CurrentTicks: s.elapsedMs,
          TotalTicks: s.estimatedMs,
          ErrorNumber: s.error,
          Filename: s.fileName,
        },
      },
      ...this.envelope("status"),
    };
  }

  private attributesMessage() {
    return {
      Attributes: {
        ...this.attributesSample.Attributes,
        ...(!this.hasCamera && { Capabilities: [] }),
        Name: this.name,
        MainboardID: this.mainboardId,
        NumberOfVideoStreamConnected: this.camera.used,
        MaximumVideoStreamAllowed: this.camera.limit,
      },
      ...this.envelope("attributes"),
    };
  }
}

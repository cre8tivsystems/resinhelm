import type { ServerResponse } from "node:http";
import type { PrinterRegistry } from "../printers/printer-registry.ts";
import {
  Camera,
  type CameraTiming,
  type CameraView,
  DEFAULT_TIMING,
} from "./camera.ts";
import { type CameraPorts, isInstalled } from "./ffmpeg.ts";

export interface CamerasOptions {
  registry: PrinterRegistry;
  /** What to run instead of ffmpeg. For tests and the simulated printer. */
  command?: string[];
  /** Where cameras send their pictures. Any port when it is null. */
  ports?: CameraPorts | null;
  timing?: Partial<CameraTiming>;
  log?: (message: string) => void;
}

/** The cameras of all saved printers. */
export class Cameras {
  private readonly registry: PrinterRegistry;
  private readonly command: string[];
  private readonly ports: CameraPorts | null;
  private readonly timing: CameraTiming;
  private readonly log: (message: string) => void;
  /** By the printer's ID and address: at a new address it is another stream. */
  private readonly cameras = new Map<string, Camera>();
  /** Of removed printers, until ffmpeg has stopped. */
  private readonly leaving = new Set<Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private missing = false;

  constructor(options: CamerasOptions) {
    this.registry = options.registry;
    this.command = options.command ?? ["ffmpeg"];
    this.ports = options.ports ?? null;
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    this.log = options.log ?? (() => {});
    this.unsubscribe = this.registry.onChange(() => this.update());
    this.update();
  }

  /** Finds out whether ffmpeg is there, before someone needs it. */
  async check(): Promise<void> {
    if (await isInstalled(this.command)) return;
    this.missing = true;
    this.log("ffmpeg was not found, so cameras can't be shown.");
    for (const camera of this.cameras.values()) camera.setMissing();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Null when the printer has no camera, or hasn't told yet. */
  view(id: string): CameraView | null {
    return this.find(id)?.view ?? null;
  }

  /** Sends the pictures to a response. False when there is no camera. */
  show(id: string, response: ServerResponse): boolean {
    const camera = this.find(id);
    camera?.add(response);
    return camera !== undefined;
  }

  /** Closes every stream, so that no printer keeps a slot in use. */
  async stop(): Promise<void> {
    this.unsubscribe();
    for (const camera of this.cameras.values()) this.leave(camera);
    this.cameras.clear();
    await Promise.all(this.leaving);
  }

  private find(id: string): Camera | undefined {
    const printer = this.registry.list().find((each) => each.id === id);
    return printer && this.cameras.get(`${id} ${printer.address}`);
  }

  private update(): void {
    const gone = new Set(this.cameras.keys());
    for (const { id, address, snapshot } of this.registry.list()) {
      if (snapshot.cameraUrl === null) continue;
      const key = `${id} ${address}`;
      gone.delete(key);
      const camera = this.cameras.get(key);
      if (camera !== undefined) {
        camera.update(snapshot);
        continue;
      }
      const added = new Camera(
        {
          command: this.command,
          ports: this.ports,
          timing: this.timing,
          refresh: () => this.registry.refresh(id),
          onChange: () => this.changed(),
          log: this.log,
        },
        snapshot,
      );
      this.cameras.set(key, added);
      if (this.missing) added.setMissing();
    }
    for (const key of gone) {
      const camera = this.cameras.get(key);
      this.cameras.delete(key);
      if (camera !== undefined) this.leave(camera);
    }
  }

  private leave(camera: Camera): void {
    const stopped = camera.stop().finally(() => this.leaving.delete(stopped));
    this.leaving.add(stopped);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

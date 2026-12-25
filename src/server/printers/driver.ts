/** What a printer is doing, in ResinHelm's own words. Listed in docs/PRD.md. */
export type PrinterState =
  | "offline"
  | "not_ready"
  | "idle"
  | "preparing"
  | "preheating"
  | "printing"
  | "pausing"
  | "paused"
  | "stopping"
  | "stopped"
  | "complete"
  | "transferring"
  | "checking_file"
  | "error"
  | "unknown";

/** Why a print could not go on. `unknown` means a code we don't recognise. */
export type PrinterError =
  | "file_check_failed"
  | "file_read_failed"
  | "resolution_mismatch"
  | "format_mismatch"
  | "model_mismatch"
  | "unknown";

/** Everything known about a printer. A null value was not reported. */
export interface PrinterSnapshot {
  state: PrinterState;
  /** When the last status arrived. Kept while the printer is offline. */
  lastUpdated: Date | null;
  mainboardId: string | null;
  name: string | null;
  model: string | null;
  firmware: string | null;
  fileName: string | null;
  layer: number | null;
  totalLayers: number | null;
  /** From 0 to 1, by layers. */
  progress: number | null;
  /** The printer's own estimate. It can be far off. */
  estimatedRemainingMs: number | null;
  /** In °C. */
  temperatures: {
    tank: number | null;
    tankTarget: number | null;
    uvLed: number | null;
  };
  error: PrinterError | null;
  releaseFilm: { used: number | null; limit: number | null };
  /** Raw protocol values, only for finding out why a state was chosen. */
  diagnostics: Record<string, unknown>;
}

/** One printer. Everything specific to a protocol stays behind this. */
export interface PrinterDriver {
  readonly snapshot: PrinterSnapshot;
  /** Connects, and keeps reconnecting until stopped. */
  start(): void;
  /** Disconnects for good. */
  stop(): void;
  /** Calls the listener after every update. Returns a function that ends it. */
  onUpdate(listener: (snapshot: PrinterSnapshot) => void): () => void;
}

/** A printer that answered on the network. */
export interface FoundPrinter {
  address: string;
  /** Stays the same when the address changes. */
  mainboardId: string;
  name: string | null;
  model: string | null;
}

/** A kind of printer: how to find one, and how to talk to it. */
export interface PrinterProtocol {
  /** Asks the whole network. Ends early when the signal aborts. */
  search(signal: AbortSignal): Promise<FoundPrinter[]>;
  /** Asks one address. Null when no printer answers there. */
  identify(address: string): Promise<FoundPrinter | null>;
  /** The driver must stay offline if another printer has taken the address. */
  createDriver(address: string, mainboardId: string): PrinterDriver;
}

/** The snapshot of a printer that has not answered yet. */
export function emptySnapshot(): PrinterSnapshot {
  return {
    state: "offline",
    lastUpdated: null,
    mainboardId: null,
    name: null,
    model: null,
    firmware: null,
    fileName: null,
    layer: null,
    totalLayers: null,
    progress: null,
    estimatedRemainingMs: null,
    temperatures: { tank: null, tankTarget: null, uvLed: null },
    error: null,
    releaseFilm: { used: null, limit: null },
    diagnostics: {},
  };
}

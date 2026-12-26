import { randomUUID } from "node:crypto";
import { MAX_NAME_LENGTH } from "../../shared/limits.ts";
import { isPrivateAddress } from "./addresses.ts";
import {
  emptySnapshot,
  type FoundPrinter,
  type PrinterDriver,
  type PrinterProtocol,
  type PrinterSnapshot,
} from "./driver.ts";
import { PrinterStore, type SavedPrinter } from "./printer-store.ts";

export interface RegistryOptions {
  dataFolder: string;
  protocol: PrinterProtocol;
  /** Which addresses may be contacted. Private networks when left out. */
  isAllowed?: (address: string) => boolean;
  /** How often to search for saved printers that are offline. */
  relocateEveryMs?: number;
}

export interface Printer {
  id: string;
  name: string;
  address: string;
  snapshot: PrinterSnapshot;
}

export interface DiscoveredPrinter {
  address: string;
  name: string | null;
  model: string | null;
  /** The ID of the saved printer, or null when it has not been added. */
  savedId: string | null;
}

export type RegistryErrorCode =
  | "address_not_allowed"
  | "no_printer_found"
  | "invalid_name"
  | "search_failed"
  | "unknown_printer"
  | "not_running";

/** A request that can't be carried out, with a reason for the user. */
export class RegistryError extends Error {
  readonly code: RegistryErrorCode;

  constructor(
    code: RegistryErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
  }
}

/** The printers that the user added. Saves them and stays connected to each. */
export class PrinterRegistry {
  private readonly store: PrinterStore;
  private readonly protocol: PrinterProtocol;
  private readonly isAllowed: (address: string) => boolean;
  private readonly relocateEveryMs: number;
  private saved: SavedPrinter[] = [];
  /** One for each saved printer, by our ID. */
  private readonly drivers = new Map<string, PrinterDriver>();
  /** Exists while running, and ends a search when stopped. */
  private running: AbortController | undefined;
  private readonly listeners = new Set<() => void>();
  private searching: Promise<FoundPrinter[]> | undefined;
  private relocateTimer: NodeJS.Timeout | undefined;

  constructor(options: RegistryOptions) {
    this.store = new PrinterStore(options.dataFolder);
    this.protocol = options.protocol;
    this.isAllowed = options.isAllowed ?? isPrivateAddress;
    this.relocateEveryMs = options.relocateEveryMs ?? 120_000;
  }

  /** Loads the saved printers and connects to them. */
  start(): void {
    if (this.running !== undefined) return;
    this.saved = this.store.load();
    this.running = new AbortController();
    for (const printer of this.saved) this.connect(printer);
    this.relocateTimer = setInterval(
      () => void this.relocate(),
      this.relocateEveryMs,
    );
  }

  /** Disconnects from every printer. They stay saved. */
  stop(): void {
    this.running?.abort();
    this.running = undefined;
    clearInterval(this.relocateTimer);
    for (const driver of this.drivers.values()) driver.stop();
    this.drivers.clear();
  }

  /** Calls the listener after every change. Returns a function that ends it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(): Printer[] {
    return this.saved.map((printer) => this.view(printer));
  }

  /** Searches the network. A saved printer that moved gets its new address. */
  async discover(): Promise<DiscoveredPrinter[]> {
    const found = await this.search();
    return found.map(({ address, mainboardId, name, model }) => ({
      address,
      name,
      model,
      savedId: this.findByMainboard(mainboardId)?.id ?? null,
    }));
  }

  /** Adds the printer at an address. One that is already saved is not added again. */
  async add(address: string): Promise<{ printer: Printer; created: boolean }> {
    this.requireRunning();
    if (!this.isAllowed(address)) {
      throw new RegistryError(
        "address_not_allowed",
        "Enter an IPv4 address on your own network.",
      );
    }
    const found = await this.protocol.identify(address);
    // Nothing below waits, so two requests can't both add the same printer.
    this.requireRunning();
    if (found === null) {
      throw new RegistryError(
        "no_printer_found",
        "No printer answered at this address. Check that it is switched on.",
      );
    }
    const existing = this.findByMainboard(found.mainboardId);
    if (existing !== undefined) {
      const printer = this.move(existing, address);
      return { printer: this.view(printer), created: false };
    }
    const printer: SavedPrinter = {
      id: randomUUID(),
      mainboardId: found.mainboardId,
      name: cleanName(found.name ?? found.model ?? "") || "Printer",
      address,
    };
    this.save([...this.saved, printer]);
    this.connect(printer);
    return { printer: this.view(printer), created: true };
  }

  rename(id: string, name: string): Printer {
    this.requireRunning();
    const printer = this.find(id);
    const cleaned = name.trim();
    if (cleaned === "" || cleaned.length > MAX_NAME_LENGTH) {
      throw new RegistryError(
        "invalid_name",
        `Enter a name of 1 to ${MAX_NAME_LENGTH} characters.`,
      );
    }
    return this.view(this.replace({ ...printer, name: cleaned }));
  }

  /** Asks a printer for all its values now. */
  refresh(id: string): void {
    this.drivers.get(id)?.refresh();
  }

  remove(id: string): void {
    this.requireRunning();
    this.find(id);
    this.save(this.saved.filter((printer) => printer.id !== id));
    this.disconnect(id);
  }

  /** Searches when a saved printer is offline, in case its address changed. */
  private async relocate(): Promise<void> {
    if (!this.saved.some((printer) => this.isOffline(printer))) return;
    try {
      await this.search();
    } catch {
      // For example no network. The next turn tries again.
    }
  }

  private async search(): Promise<FoundPrinter[]> {
    const { signal } = this.requireRunning();
    // Two searches at once would only send more requests.
    this.searching ??= this.protocol
      .search(signal)
      .catch((cause) => {
        throw new RegistryError(
          "search_failed",
          "The search could not be sent. Check this computer's network connection.",
          { cause },
        );
      })
      .finally(() => {
        this.searching = undefined;
      });
    const found = (await this.searching).filter(({ address }) =>
      this.isAllowed(address),
    );
    if (signal.aborted) return found;
    for (const { mainboardId, address } of found) {
      const printer = this.findByMainboard(mainboardId);
      // One that still answers stays put. It may have two addresses, and any
      // device on the network could claim its ID.
      if (printer !== undefined && this.isOffline(printer)) {
        this.move(printer, address);
      }
    }
    return found;
  }

  private move(printer: SavedPrinter, address: string): SavedPrinter {
    if (printer.address === address) return printer;
    const moved = this.replace({ ...printer, address });
    this.disconnect(moved.id);
    this.connect(moved);
    return moved;
  }

  private replace(changed: SavedPrinter): SavedPrinter {
    this.save(
      this.saved.map((printer) =>
        printer.id === changed.id ? changed : printer,
      ),
    );
    return changed;
  }

  /** Writes the file first, so that memory never runs ahead of it. */
  private save(printers: SavedPrinter[]): void {
    this.store.save(printers);
    this.saved = printers;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private connect({ id, address, mainboardId }: SavedPrinter): void {
    // The file may have been edited by hand.
    if (!this.isAllowed(address)) return;
    const driver = this.protocol.createDriver(address, mainboardId);
    this.drivers.set(id, driver);
    driver.onUpdate(() => this.changed());
    driver.start();
  }

  private disconnect(id: string): void {
    this.drivers.get(id)?.stop();
    this.drivers.delete(id);
  }

  private view({ id, name, address, mainboardId }: SavedPrinter): Printer {
    const snapshot = this.drivers.get(id)?.snapshot ?? {
      ...emptySnapshot(),
      mainboardId,
    };
    return { id, name, address, snapshot };
  }

  private isOffline({ id }: SavedPrinter): boolean {
    return (this.drivers.get(id)?.snapshot.state ?? "offline") === "offline";
  }

  private find(id: string): SavedPrinter {
    const printer = this.saved.find((saved) => saved.id === id);
    if (printer === undefined) {
      throw new RegistryError("unknown_printer", "This printer is not saved.");
    }
    return printer;
  }

  private findByMainboard(mainboardId: string): SavedPrinter | undefined {
    return this.saved.find((saved) => saved.mainboardId === mainboardId);
  }

  private requireRunning(): AbortController {
    if (this.running === undefined) {
      throw new RegistryError("not_running", "The service is stopping.");
    }
    return this.running;
  }
}

/** Shortens what a printer calls itself to what we can save. */
function cleanName(name: string): string {
  return name.trim().slice(0, MAX_NAME_LENGTH).trim();
}

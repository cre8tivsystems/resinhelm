import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Type from "typebox";
import Value from "typebox/value";
import { MAX_NAME_LENGTH } from "../../shared/limits.ts";

const SavedPrinter = Type.Object({
  /** Our own ID, so that the mainboard ID stays out of web addresses and logs. */
  id: Type.String({ minLength: 1 }),
  mainboardId: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1, maxLength: MAX_NAME_LENGTH }),
  address: Type.String({ minLength: 1 }),
});

export type SavedPrinter = Type.Static<typeof SavedPrinter>;

const SavedFile = Type.Object({
  version: Type.Literal(1),
  printers: Type.Array(SavedPrinter),
});

/** Keeps the list of printers in one file in the data folder. */
export class PrinterStore {
  private readonly folder: string;
  private readonly file: string;

  constructor(folder: string) {
    this.folder = folder;
    this.file = join(folder, "printers.json");
  }

  /** Fails on a damaged file, rather than losing the printers in it. */
  load(): SavedPrinter[] {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    try {
      return Value.Parse(SavedFile, JSON.parse(text)).printers;
    } catch (cause) {
      throw new Error(
        `Can't read the saved printers in ${this.file}. Repair or remove the file.`,
        { cause },
      );
    }
  }

  /** Replaces the file in one step, so a crash can't leave half of it. */
  save(printers: SavedPrinter[]): void {
    mkdirSync(this.folder, { recursive: true });
    const draft = `${this.file}.tmp`;
    const content = JSON.stringify({ version: 1, printers }, null, 2);
    writeFileSync(draft, `${content}\n`, { flush: true });
    renameSync(draft, this.file);
  }
}

import { join } from "node:path";
import Type from "typebox";
import { MAX_NAME_LENGTH } from "../../shared/limits.ts";
import { readJsonFile, writeJsonFile } from "../json-file.ts";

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
  private readonly file: string;

  constructor(folder: string) {
    this.file = join(folder, "printers.json");
  }

  /** Fails on a damaged file, rather than losing the printers in it. */
  load(): SavedPrinter[] {
    return readJsonFile(this.file, SavedFile, "saved printers")?.printers ?? [];
  }

  save(printers: SavedPrinter[]): void {
    writeJsonFile(this.file, { version: 1, printers });
  }
}

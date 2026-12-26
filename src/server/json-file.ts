import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type Type from "typebox";
import Value from "typebox/value";

/**
 * Reads a file that `writeJsonFile` wrote. Null when there is none. Fails on a
 * damaged file, rather than losing what is in it.
 */
export function readJsonFile<T extends Type.TSchema>(
  file: string,
  schema: T,
  what: string,
): Type.Static<T> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return Value.Parse(schema, JSON.parse(text)) as Type.Static<T>;
  } catch (cause) {
    throw new Error(
      `Can't read the ${what} in ${file}. Repair or remove the file.`,
      { cause },
    );
  }
}

/**
 * Replaces the file in one step, so a crash can't leave half of it. On Linux
 * and macOS, only the user who runs the service can read it.
 */
export function writeJsonFile(file: string, content: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const draft = `${file}.tmp`;
  const text = `${JSON.stringify(content, null, 2)}\n`;
  writeFileSync(draft, text, { flush: true, mode: 0o600 });
  renameSync(draft, file);
}

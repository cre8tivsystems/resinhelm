import {
  randomBytes,
  type ScryptOptions,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { join } from "node:path";
import Type from "typebox";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from "../../shared/limits.ts";
import { readJsonFile, writeJsonFile } from "../json-file.ts";

const HASH_BYTES = 32;
/** One of OWASP's recommended sets. Needs 32 MiB, so a small computer copes. */
const COST: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 ** 2 };

const SavedPassword = Type.Object({
  version: Type.Literal(1),
  salt: Type.String({ minLength: 1 }),
  hash: Type.String({ minLength: 1 }),
});
export type SavedPassword = Type.Static<typeof SavedPassword>;

const fileIn = (dataFolder: string) => join(dataFolder, "password.json");

/** Null when no password is set. */
export function loadPassword(dataFolder: string): SavedPassword | null {
  return readJsonFile(fileIn(dataFolder), SavedPassword, "password");
}

/** Saves only a hash, from which the password can't be read. */
export async function savePassword(
  dataFolder: string,
  password: string,
): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(
      `Use a password of at most ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  const saved: SavedPassword = {
    version: 1,
    salt: salt.toString("base64"),
    hash: hash.toString("base64"),
  };
  writeJsonFile(fileIn(dataFolder), saved);
}

export async function isPassword(
  saved: SavedPassword,
  password: string,
): Promise<boolean> {
  const expected = Buffer.from(saved.hash, "base64");
  const actual = await derive(password, Buffer.from(saved.salt, "base64"));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Keyboards can send the same letter in different ways.
    const text = password.normalize("NFKC");
    scrypt(text, salt, HASH_BYTES, COST, (error, key) => {
      if (error === null) resolve(key);
      else reject(error);
    });
  });
}

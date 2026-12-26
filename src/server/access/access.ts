import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import Type from "typebox";
import { MAX_NAME_LENGTH } from "../../shared/limits.ts";
import { readJsonFile, writeJsonFile } from "../json-file.ts";
import { isPassword, loadPassword, type SavedPassword } from "./password.ts";

/** Everyone logs in again after this time. */
export const SESSION_MS = 14 * 24 * 60 * 60_000;
const MAX_ATTEMPTS = 10;
const ATTEMPTS_MS = 60_000;

const SavedToken = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1, maxLength: MAX_NAME_LENGTH }),
  createdAt: Type.String({ minLength: 1 }),
  /** The token itself is not saved. */
  hash: Type.String({ minLength: 1 }),
});
export type SavedToken = Type.Static<typeof SavedToken>;

const SavedTokens = Type.Object({
  version: Type.Literal(1),
  tokens: Type.Array(SavedToken),
});

export type AccessErrorCode =
  | "invalid_name"
  | "no_password_set"
  | "too_many_attempts"
  | "unknown_token"
  | "wrong_password";

export class AccessError extends Error {
  readonly code: AccessErrorCode;

  constructor(code: AccessErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Who sent a request: someone who logged in, or other software. */
export interface Caller {
  kind: "session" | "token";
  id: string;
}

/** Decides who may use the service. Without a password, everyone may. */
export class Access {
  private readonly password: SavedPassword | null;
  private readonly tokenFile: string;
  private tokens: SavedToken[];
  /** Session IDs by the hash of their secret. A restart logs everyone out. */
  private readonly sessions = new Map<string, string>();
  private readonly attempts = new Map<string, number>();
  /** Emits a caller's ID when it loses its access. */
  private readonly ended = new EventEmitter().setMaxListeners(0);

  constructor(dataFolder: string) {
    this.password = loadPassword(dataFolder);
    this.tokenFile = join(dataFolder, "tokens.json");
    this.tokens =
      readJsonFile(this.tokenFile, SavedTokens, "API tokens")?.tokens ?? [];
  }

  get loginRequired(): boolean {
    return this.password !== null;
  }

  /** Returns the secret of a new session. `from` is the sender's address. */
  async logIn(password: string, from: string): Promise<string> {
    if (this.password === null) throw noPassword();
    // Counted before the check, so that many at once don't get through.
    this.countAttempt(from);
    if (!(await isPassword(this.password, password))) {
      throw new AccessError("wrong_password", "The password is wrong.");
    }
    this.forgetAttempt(from);
    const secret = newSecret();
    const key = hash(secret);
    const id = randomUUID();
    this.sessions.set(key, id);
    setTimeout(() => this.logOut(id), SESSION_MS).unref();
    return secret;
  }

  logOut(id: string): void {
    for (const [key, each] of this.sessions) {
      if (each === id) this.sessions.delete(key);
    }
    this.ended.emit(id);
  }

  findSession(secret: string): Caller | null {
    const id = this.sessions.get(hash(secret));
    return id === undefined ? null : { kind: "session", id };
  }

  findToken(secret: string): Caller | null {
    const wanted = hash(secret);
    const token = this.tokens.find((each) => each.hash === wanted);
    return token === undefined ? null : { kind: "token", id: token.id };
  }

  listTokens(): SavedToken[] {
    return [...this.tokens];
  }

  /** The secret is available only now. */
  createToken(name: string): { token: SavedToken; secret: string } {
    // Without a password a token would protect nothing.
    if (this.password === null) throw noPassword();
    const trimmed = name.trim();
    if (trimmed === "") {
      throw new AccessError("invalid_name", "Give the token a name.");
    }
    const secret = `resinhelm_${newSecret()}`;
    const token: SavedToken = {
      id: randomUUID(),
      name: trimmed,
      createdAt: new Date().toISOString(),
      hash: hash(secret),
    };
    this.saveTokens([...this.tokens, token]);
    return { token, secret };
  }

  revokeToken(id: string): void {
    const kept = this.tokens.filter((token) => token.id !== id);
    if (kept.length === this.tokens.length) {
      throw new AccessError("unknown_token", "There is no such API token.");
    }
    this.saveTokens(kept);
    this.ended.emit(id);
  }

  /** Calls back once if the caller loses its access. Returns a way to stop. */
  onEnded(caller: Caller, callback: () => void): () => void {
    this.ended.once(caller.id, callback);
    return () => this.ended.off(caller.id, callback);
  }

  private saveTokens(tokens: SavedToken[]): void {
    // Saved first: if that fails, nothing has changed.
    writeJsonFile(this.tokenFile, { version: 1, tokens });
    this.tokens = tokens;
  }

  /** Behind a proxy, everyone has the proxy's address and shares one count. */
  private countAttempt(from: string): void {
    const count = this.attempts.get(from);
    if (count !== undefined && count >= MAX_ATTEMPTS) {
      throw new AccessError(
        "too_many_attempts",
        "Too many attempts. Wait a minute, then try again.",
      );
    }
    if (count === undefined) {
      setTimeout(() => this.attempts.delete(from), ATTEMPTS_MS).unref();
    }
    this.attempts.set(from, (count ?? 0) + 1);
  }

  /**
   * A right password doesn't count. The wrong ones before it still do, because
   * behind a proxy they can be someone else's.
   */
  private forgetAttempt(from: string): void {
    const count = this.attempts.get(from);
    if (count !== undefined) this.attempts.set(from, Math.max(0, count - 1));
  }
}

function noPassword(): AccessError {
  return new AccessError(
    "no_password_set",
    "No password is set, so nobody needs to log in.",
  );
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Fast is fine here: unlike a password, a random secret can't be guessed. */
function hash(secret: string): string {
  return createHash("sha256").update(secret).digest("base64url");
}

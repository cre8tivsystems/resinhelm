import { useEffect, useState } from "react";
import type {
  AddPrinter,
  ApiError,
  ApiToken,
  ApiTokenList,
  CreateToken,
  FoundPrinters,
  LogIn,
  NewApiToken,
  Printer,
  PrinterList,
  RenamePrinter,
  Session,
} from "../shared/api.ts";

const RETRY_MS = 3_000;

/** Sends a request to the public API. Fails with a message for the user. */
async function send(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("ResinHelm can't be reached. Check that it is running.");
  }
  if (response.ok) return response;
  const error = (await response.json().catch(() => null)) as ApiError | null;
  throw new Error(error?.message ?? `The request failed (${response.status}).`);
}

export async function findPrinters(): Promise<FoundPrinters["printers"]> {
  const response = await send("POST", "/discovery");
  return ((await response.json()) as FoundPrinters).printers;
}

export async function addPrinter(
  address: string,
): Promise<{ printer: Printer; created: boolean }> {
  const body: AddPrinter = { address };
  const response = await send("POST", "/printers", body);
  return {
    printer: (await response.json()) as Printer,
    created: response.status === 201,
  };
}

export async function renamePrinter(id: string, name: string): Promise<void> {
  const body: RenamePrinter = { name };
  await send("PATCH", `/printers/${encodeURIComponent(id)}`, body);
}

export async function removePrinter(id: string): Promise<void> {
  await send("DELETE", `/printers/${encodeURIComponent(id)}`);
}

/** Where an image shows the camera. Each time new, so that none is reused. */
export function cameraUrl(id: string): string {
  return `/api/v1/printers/${encodeURIComponent(id)}/camera?at=${Date.now()}`;
}

export async function logIn(password: string): Promise<void> {
  const body: LogIn = { password };
  await send("POST", "/session", body);
}

export async function logOut(): Promise<void> {
  await send("DELETE", "/session");
}

export async function listTokens(): Promise<ApiToken[]> {
  const response = await send("GET", "/tokens");
  return ((await response.json()) as ApiTokenList).tokens;
}

export async function createToken(name: string): Promise<NewApiToken> {
  const body: CreateToken = { name };
  const response = await send("POST", "/tokens", body);
  return (await response.json()) as NewApiToken;
}

export async function revokeToken(id: string): Promise<void> {
  await send("DELETE", `/tokens/${encodeURIComponent(id)}`);
}

/** Null when a login is needed first. */
async function readSession(): Promise<Session | null> {
  const response = await fetch("/api/v1/session");
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`Status ${response.status}`);
  return (await response.json()) as Session;
}

export interface LivePrinters {
  /** Null until the service answers for the first time. */
  printers: Printer[] | null;
  connected: boolean;
  /**
   * Whether the user must log in now, has logged in, or doesn't need to. Null
   * until that is known.
   */
  login: "needed" | "done" | "not_required" | null;
  /** Starts again. For after a login or logout. */
  restart: () => void;
}

type Live = Omit<LivePrinters, "restart">;

const START: Live = { printers: null, connected: true, login: null };

/** Follows every printer. Reconnects by itself. */
export function useLivePrinters(): LivePrinters {
  const [live, setLive] = useState<Live>(START);
  const [round, setRound] = useState(0);

  // A new round starts it again.
  useEffect(() => {
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const lost = () => setLive((last) => ({ ...last, connected: false }));
    const retryLater = () => {
      retry = setTimeout(connect, RETRY_MS);
    };
    const connect = async () => {
      // Asked first, because an EventSource doesn't tell why it was refused.
      let session: Session | null;
      try {
        session = await readSession();
      } catch {
        if (stopped) return;
        lost();
        retryLater();
        return;
      }
      if (stopped) return;
      if (session === null) {
        // Also takes the printers off the page.
        setLive({ ...START, login: "needed" });
        return;
      }
      const login = session.loginRequired ? "done" : "not_required";
      setLive((last) => ({ ...last, login }));
      follow();
    };
    const follow = () => {
      const events = new EventSource("/api/v1/events");
      source = events;
      events.addEventListener("printers", (event) => {
        const { printers } = JSON.parse(event.data) as PrinterList;
        setLive((last) => ({ ...last, printers, connected: true }));
      });
      events.addEventListener("error", () => {
        lost();
        // The browser tries again after a lost connection, but not after an
        // error answer.
        if (events.readyState === EventSource.CLOSED) retryLater();
      });
    };

    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [round]);

  const restart = () => {
    setLive(START);
    setRound((last) => last + 1);
  };
  return { ...live, restart };
}

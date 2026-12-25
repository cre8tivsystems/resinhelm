import { useEffect, useState } from "react";
import type {
  AddPrinter,
  ApiError,
  FoundPrinters,
  Printer,
  PrinterList,
  RenamePrinter,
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

export interface LivePrinters {
  /** Null until the service answers for the first time. */
  printers: Printer[] | null;
  connected: boolean;
}

/** Follows every printer. Reconnects by itself. */
export function useLivePrinters(): LivePrinters {
  const [live, setLive] = useState<LivePrinters>({
    printers: null,
    connected: true,
  });

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      source = new EventSource("/api/v1/events");
      source.addEventListener("printers", (event) => {
        const { printers } = JSON.parse(event.data) as PrinterList;
        setLive({ printers, connected: true });
      });
      source.addEventListener("error", () => {
        setLive(({ printers }) => ({ printers, connected: false }));
        // The browser tries again after a lost connection, but not after an
        // error answer.
        if (source.readyState === EventSource.CLOSED) {
          retry = setTimeout(connect, RETRY_MS);
        }
      });
    };
    connect();
    return () => {
      clearTimeout(retry);
      source.close();
    };
  }, []);

  return live;
}

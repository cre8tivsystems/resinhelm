import { type ReactElement, useEffect, useState } from "react";
import type { Health } from "../shared/api.ts";

type ServiceState = "checking" | Health["status"] | "unreachable";

const MESSAGES: Record<ServiceState, string> = {
  checking: "Checking the service…",
  ok: "The service is running.",
  unreachable: "The service can't be reached.",
};

/** Asks the service for its health through the public API. */
async function fetchHealth(signal: AbortSignal): Promise<Health> {
  const response = await fetch("/api/v1/health", { signal });
  if (!response.ok) throw new Error(`Health returned ${response.status}`);
  return (await response.json()) as Health;
}

/** The whole page. Printers arrive in issue #12. */
export function App(): ReactElement {
  const [state, setState] = useState<ServiceState>("checking");

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((health) => setState(health.status))
      .catch(() => {
        if (!controller.signal.aborted) setState("unreachable");
      });
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>ResinHelm</h1>
      <p role="status">{MESSAGES[state]}</p>
    </main>
  );
}

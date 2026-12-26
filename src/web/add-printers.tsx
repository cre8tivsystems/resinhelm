import {
  type FormEvent,
  type ReactElement,
  useId,
  useRef,
  useState,
} from "react";
import type { FoundPrinters, Printer } from "../shared/api.ts";
import { addPrinter, findPrinters } from "./service.ts";

type Found = FoundPrinters["printers"][number];
type Busy = "searching" | "adding" | null;

/** Finds printers on the network, and adds them. */
export function AddPrinters({ saved }: { saved: Printer[] }): ReactElement {
  const [found, setFound] = useState<Found[]>([]);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  // The state above changes only at the next render, too late to stop a second
  // activation at the same moment.
  const running = useRef(false);
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const headingId = useId();
  const addressId = useId();
  const hintId = useId();

  /** Runs one thing at a time, and shows how it ended. */
  const run = async (kind: Busy, action: () => Promise<string>) => {
    if (running.current) return;
    running.current = true;
    setBusy(kind);
    setProblem(null);
    setMessage(kind === "searching" ? "Searching your network…" : "Adding…");
    try {
      setMessage(await action());
    } catch (error) {
      setMessage("");
      setProblem((error as Error).message);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  const search = () =>
    run("searching", async () => {
      setFound([]);
      const printers = await findPrinters();
      setFound(printers);
      if (printers.length === 0) {
        return "No printers found. Check that the printer is switched on and on the same network, or add it by IP address.";
      }
      return printers.length === 1
        ? "Found 1 printer."
        : `Found ${printers.length} printers.`;
    });

  const add = (target: string) =>
    run("adding", async () => {
      const { printer, created } = await addPrinter(target);
      // The button of a found printer goes away now, or at the next live
      // update. If it has the focus, the focus needs a new place.
      const focused = document.activeElement;
      if (focused === document.body || list.current?.contains(focused)) {
        heading.current?.focus();
      }
      return created
        ? `Added ${printer.name}.`
        : `${printer.name} was already added.`;
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await add(address.trim());
  };

  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>
        Add a printer
      </h2>
      <button
        type="button"
        className="main"
        onClick={search}
        // Not "disabled": that would drop the keyboard focus.
        aria-disabled={busy !== null}
      >
        Find printers
      </button>
      {found.length > 0 && (
        <ul ref={list}>
          {found.map((printer) => {
            const { address: at, name, model, printerId } = printer;
            const isSaved = saved.some(
              (each) => each.id === printerId || each.address === at,
            );
            const label = name ?? model ?? at;
            return (
              <li key={at}>
                <span>
                  <strong>{label}</strong>
                  <span className="quiet">
                    {[model, at].filter((part) => part !== null).join(", ")}
                  </span>
                </span>
                {isSaved ? (
                  <span className="quiet">Added</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => add(at)}
                    aria-disabled={busy !== null}
                    aria-label={`Add ${label}`}
                  >
                    Add
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <form onSubmit={submit}>
        <label htmlFor={addressId}>Or add it by IP address</label>
        <p id={hintId} className="quiet">
          The printer's network settings show its address. The printer must be
          switched on.
        </p>
        <div className="row">
          <input
            id={addressId}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            aria-describedby={hintId}
            autoComplete="off"
            inputMode="decimal"
            required
          />
          <button type="submit" aria-disabled={busy !== null}>
            Add
          </button>
        </div>
      </form>
      <p role="status">{message}</p>
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

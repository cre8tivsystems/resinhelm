import { type ReactElement, useRef, useState } from "react";
import { AddPrinters } from "./add-printers.tsx";
import { ApiTokens } from "./api-tokens.tsx";
import { LogIn } from "./log-in.tsx";
import { PrinterCard } from "./printer-card.tsx";
import { logOut, useLivePrinters } from "./service.ts";

/** The whole page. */
export function App(): ReactElement {
  const { printers, connected, login, restart } = useLivePrinters();
  const [message, setMessage] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  const removed = (name: string) => {
    setMessage(`Removed ${name}.`);
    // The button that was used is gone, so the focus needs a new place.
    heading.current?.focus();
  };

  const loggedIn = () => {
    setMessage("");
    restart();
    // The form is about to go, so the focus needs a new place.
    heading.current?.focus();
  };

  const leave = async () => {
    try {
      await logOut();
      setMessage("Logged out.");
      restart();
    } catch (error) {
      setMessage((error as Error).message);
    }
  };

  return (
    <>
      <header className="top">
        <h1 ref={heading} tabIndex={-1}>
          ResinHelm
        </h1>
        {login === "done" && (
          <button type="button" onClick={leave}>
            Log out
          </button>
        )}
      </header>
      <main>
        {!connected && (
          <p className="problem" role="alert">
            The connection to ResinHelm is lost. Trying again…
            {printers !== null && " These values may be out of date."}
          </p>
        )}
        <p role="status">{message}</p>
        {login === "needed" && <LogIn onDone={loggedIn} />}
        {printers === null && connected && login !== "needed" && (
          <p>Loading…</p>
        )}
        {printers?.length === 0 && (
          <div className="empty">
            <h2>No printers yet</h2>
            <p>
              Switch on your printer and connect it to the same network as this
              computer. Then choose “Find printers”. If it isn't found, add it
              by its IP address.
            </p>
          </div>
        )}
        {printers !== null && (
          <>
            <div className="cards">
              {printers.map((printer) => (
                <PrinterCard
                  key={printer.id}
                  printer={printer}
                  onRemoved={removed}
                />
              ))}
            </div>
            <AddPrinters saved={printers} />
            {login === "done" && <ApiTokens />}
          </>
        )}
      </main>
    </>
  );
}

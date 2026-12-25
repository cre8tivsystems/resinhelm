import { type ReactElement, useRef, useState } from "react";
import { AddPrinters } from "./add-printers.tsx";
import { PrinterCard } from "./printer-card.tsx";
import { useLivePrinters } from "./service.ts";

/** The whole page. */
export function App(): ReactElement {
  const { printers, connected } = useLivePrinters();
  const [message, setMessage] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  const removed = (name: string) => {
    setMessage(`Removed ${name}.`);
    // The button that was used is gone, so the focus needs a new place.
    heading.current?.focus();
  };

  return (
    <>
      <header className="top">
        <h1 ref={heading} tabIndex={-1}>
          ResinHelm
        </h1>
      </header>
      <main>
        {!connected && (
          <p className="problem" role="alert">
            The connection to ResinHelm is lost. Trying again…
            {printers !== null && " These values may be out of date."}
          </p>
        )}
        <p role="status">{message}</p>
        {printers === null && connected && <p>Loading…</p>}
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
          </>
        )}
      </main>
    </>
  );
}

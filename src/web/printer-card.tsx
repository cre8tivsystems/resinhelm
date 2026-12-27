import {
  type FormEvent,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { Printer, PrintJob } from "../shared/api.ts";
import { MAX_NAME_LENGTH } from "../shared/limits.ts";
import { CameraView } from "./camera-view.tsx";
import {
  ERROR_MESSAGES,
  formatDuration,
  formatPercent,
  formatTime,
  STATE_NAMES,
} from "./format.ts";
import { removePrinter, renamePrinter } from "./service.ts";

interface PrinterCardProps {
  printer: Printer;
  onRemoved: (name: string) => void;
}

/** Everything about one printer. */
export function PrinterCard({
  printer,
  onRemoved,
}: PrinterCardProps): ReactElement {
  const headingId = useId();
  const { name, model, state, online, lastUpdated, job, error } = printer;
  return (
    <article className="card" data-state={state} aria-labelledby={headingId}>
      <header>
        <h2 id={headingId}>{name}</h2>
        {model !== null && <p className="quiet">{model}</p>}
      </header>
      <p className="state">{STATE_NAMES[state]}</p>
      {!online && (
        <p className="notice">
          {lastUpdated === null
            ? "This printer hasn't answered since ResinHelm started."
            : "This printer doesn't answer. These are its last known values."}
        </p>
      )}
      {state === "preheating" && (
        <p className="quiet">
          The vat is warming up. This can take some minutes.
        </p>
      )}
      {error !== null && <p className="problem">{ERROR_MESSAGES[error]}</p>}
      {printer.camera !== null && (
        <CameraView id={printer.id} name={name} camera={printer.camera} />
      )}
      {job !== null && <Job job={job} />}
      <Readings printer={printer} />
      <p className="quiet">
        Last updated:{" "}
        {lastUpdated === null ? (
          "never"
        ) : (
          <time dateTime={lastUpdated}>{formatTime(lastUpdated)}</time>
        )}
      </p>
      <Actions printer={printer} onRemoved={onRemoved} />
    </article>
  );
}

function Job({ job }: { job: PrintJob }): ReactElement {
  const { fileName, layer, totalLayers, progress, estimatedRemainingMs } = job;
  return (
    <div className="job">
      {fileName !== null && <p className="file">{fileName}</p>}
      {progress !== null && (
        <div className="progress">
          <progress value={progress} aria-label="Print progress" />
          <span>{formatPercent(progress)}</span>
        </div>
      )}
      <dl>
        {layer !== null && (
          <Reading name="Layer">
            {totalLayers === null ? `${layer}` : `${layer} of ${totalLayers}`}
          </Reading>
        )}
        {estimatedRemainingMs !== null && (
          <Reading name="Time left (estimate)">
            {formatDuration(estimatedRemainingMs)}
          </Reading>
        )}
      </dl>
    </div>
  );
}

function Readings({ printer }: { printer: Printer }): ReactElement {
  const { tank, tankTarget, uvLed } = printer.temperatures;
  const { used, limit } = printer.releaseFilm;
  return (
    <dl>
      {tank !== null && (
        <Reading name="Vat">
          {`${Math.round(tank)} °C`}
          {tankTarget !== null && ` (target ${Math.round(tankTarget)} °C)`}
        </Reading>
      )}
      {uvLed !== null && (
        <Reading name="UV LED">{`${Math.round(uvLed)} °C`}</Reading>
      )}
      {used !== null && (
        <Reading name="Release film used">
          {used.toLocaleString()}
          {limit === null || limit === 0
            ? " (limit unknown)"
            : ` of ${limit.toLocaleString()} (${formatPercent(used / limit)})`}
        </Reading>
      )}
    </dl>
  );
}

function Reading(props: {
  name: string;
  children: React.ReactNode;
}): ReactElement {
  return (
    <div>
      <dt>{props.name}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

function Actions({ printer, onRemoved }: PrinterCardProps): ReactElement {
  const [renaming, setRenaming] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const wasRenaming = useRef(false);

  // The form is gone, so the keyboard focus needs a new place. In an effect,
  // because only then is the button back.
  useEffect(() => {
    if (wasRenaming.current && !renaming) renameButton.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  if (renaming) {
    return <RenameForm printer={printer} onDone={() => setRenaming(false)} />;
  }
  return (
    <div className="actions">
      <button
        type="button"
        ref={renameButton}
        onClick={() => setRenaming(true)}
        aria-label={`Rename ${printer.name}`}
      >
        Rename
      </button>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        aria-label={`Remove ${printer.name}`}
      >
        Remove
      </button>
      <RemoveDialog ref={dialog} printer={printer} onRemoved={onRemoved} />
    </div>
  );
}

function RenameForm(props: {
  printer: Printer;
  onDone: () => void;
}): ReactElement {
  const { printer, onDone } = props;
  const [name, setName] = useState(printer.name);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  useEffect(() => input.current?.select(), []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await renamePrinter(printer.id, name);
      onDone();
    } catch (error) {
      setProblem((error as Error).message);
    }
  };

  return (
    <form
      onSubmit={save}
      onKeyDown={(event) => {
        if (event.key === "Escape") onDone();
      }}
    >
      <label htmlFor={inputId}>New name</label>
      <input
        id={inputId}
        ref={input}
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={MAX_NAME_LENGTH}
        required
      />
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="main">
          Save
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RemoveDialog(
  props: PrinterCardProps & { ref: React.RefObject<HTMLDialogElement | null> },
): ReactElement {
  const { printer, onRemoved, ref } = props;
  const [problem, setProblem] = useState<string | null>(null);
  const headingId = useId();

  const remove = async () => {
    try {
      await removePrinter(printer.id);
      // Closed first, because nothing behind an open dialog can get the focus.
      ref.current?.close();
      onRemoved(printer.name);
    } catch (error) {
      setProblem((error as Error).message);
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onClose={() => setProblem(null)}
    >
      <h2 id={headingId}>Remove {printer.name}?</h2>
      <p>
        ResinHelm stops showing it. The printer itself isn't changed, and you
        can add it again.
      </p>
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <button type="button" onClick={() => ref.current?.close()}>
          Cancel
        </button>
        <button type="button" className="main" onClick={remove}>
          Remove printer
        </button>
      </div>
    </dialog>
  );
}

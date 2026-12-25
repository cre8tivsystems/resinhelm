import {
  type FormEvent,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { MAX_PASSWORD_LENGTH } from "../shared/limits.ts";
import { logIn } from "./service.ts";

/** Asks for the password. Shown instead of the printers. */
export function LogIn({ onDone }: { onDone: () => void }): ReactElement {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const inputId = useId();
  useEffect(() => input.current?.focus(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await logIn(password);
      onDone();
    } catch (error) {
      setProblem((error as Error).message);
      setBusy(false);
      input.current?.select();
    }
  };

  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId}>Log in</h2>
      <form onSubmit={submit}>
        <label htmlFor={inputId}>Password</label>
        <div className="row">
          <input
            id={inputId}
            ref={input}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            maxLength={MAX_PASSWORD_LENGTH}
            required
          />
          <button type="submit" className="main" aria-disabled={busy}>
            Log in
          </button>
        </div>
      </form>
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

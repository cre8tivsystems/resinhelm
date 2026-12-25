import {
  type FormEvent,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ApiToken, NewApiToken } from "../shared/api.ts";
import { MAX_NAME_LENGTH } from "../shared/limits.ts";
import { formatTime } from "./format.ts";
import { createToken, listTokens, revokeToken } from "./service.ts";

/** Lets other software use the service, without knowing the password. */
export function ApiTokens(): ReactElement {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [created, setCreated] = useState<NewApiToken | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // The state changes only at the next render, too late to stop a second
  // activation at the same moment.
  const running = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const nameId = useId();
  const secretId = useId();
  const dialogId = useId();

  /** Does one thing at a time, and shows what went wrong. */
  const run = async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setProblem(null);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      running.current = false;
    }
  };

  useEffect(() => {
    listTokens().then(setTokens, (error: Error) => setProblem(error.message));
  }, []);

  // Ready to copy.
  useEffect(() => {
    if (created !== null) secret.current?.select();
  }, [created]);

  const create = (event: FormEvent) => {
    event.preventDefault();
    return run(async () => {
      setCreated(await createToken(name));
      setName("");
      setTokens(await listTokens());
    });
  };

  const revoke = (token: ApiToken) =>
    run(async () => {
      dialog.current?.close();
      await revokeToken(token.id);
      if (created?.id === token.id) setCreated(null);
      setTokens(await listTokens());
      setMessage(`Revoked ${token.name}.`);
      // The button that was used is gone, so the focus needs a new place.
      heading.current?.focus();
    });

  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>
        API tokens
      </h2>
      <p className="quiet">
        A token lets other software see and change everything here. Make one for
        each program, so that you can revoke it on its own.
      </p>
      {tokens.length > 0 && (
        <ul>
          {tokens.map((token) => (
            <li key={token.id}>
              <span>
                <strong>{token.name}</strong>
                <span className="quiet">
                  Created {formatTime(token.createdAt)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setRevoking(token);
                  dialog.current?.showModal();
                }}
                aria-label={`Revoke ${token.name}`}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create}>
        <label htmlFor={nameId}>Name of the program</label>
        <div className="row">
          <input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={MAX_NAME_LENGTH}
            autoComplete="off"
            required
          />
          <button type="submit">Create token</button>
        </div>
      </form>
      {created !== null && (
        <div className="created">
          <label htmlFor={secretId}>Token for {created.name}</label>
          <p className="notice">Copy it now. It won't be shown again.</p>
          <input id={secretId} ref={secret} value={created.token} readOnly />
        </div>
      )}
      <p role="status">{message}</p>
      {problem !== null && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <dialog ref={dialog} aria-labelledby={dialogId}>
        <h2 id={dialogId}>Revoke {revoking?.name}?</h2>
        <p>The program that uses this token loses its access at once.</p>
        <div className="actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            type="button"
            className="main"
            onClick={() => revoking !== null && revoke(revoking)}
          >
            Revoke token
          </button>
        </div>
      </dialog>
    </section>
  );
}

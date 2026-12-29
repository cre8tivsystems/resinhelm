import { type ReactElement, useCallback, useState } from "react";
import type { Camera, CameraBlocked, CameraState } from "../shared/api.ts";
import { cameraUrl } from "./service.ts";

const BLOCKED: Record<CameraBlocked, string> = {
  checking: "Checking whether the printer has closed the last stream.",
  ffmpeg_missing:
    "The camera needs ffmpeg. Install it on the computer that runs ResinHelm, then restart ResinHelm.",
  first_layers:
    "The camera can be opened from layer 3. Opening it earlier in a print can jam it.",
  printer_not_ready: "The camera can be opened when the printer is ready.",
  streams_in_use: "The printer allows no more camera streams.",
};

const WATCHING: Record<CameraState, string> = {
  off: "Opening the camera. This can take 10 seconds.",
  starting: "Opening the camera. This can take 10 seconds.",
  live: "",
  waiting:
    "Waiting for the picture. It continues by itself when the printer answers.",
  closing: "",
};

/** The camera of one printer. Nothing is opened until the user asks. */
export function CameraView(props: {
  id: string;
  name: string;
  camera: Camera;
}): ReactElement {
  const { id, name, camera } = props;
  // Kept while watching: a new address would start the picture again.
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState(false);
  const { state, blocked, streams } = camera;
  const watching = url !== null;

  const show = () => {
    if (blocked !== null) return;
    setProblem(false);
    setUrl(cameraUrl(id));
  };
  const failed = () => {
    setUrl(null);
    setProblem(true);
  };

  return (
    <section className="camera" aria-label={`Camera of ${name}`}>
      {url !== null && <Picture url={url} name={name} onFailed={failed} />}
      <p className="quiet" role="status">
        {watching ? WATCHING[state] : blocked !== null && BLOCKED[blocked]}
      </p>
      {problem && !watching && (
        <p className="problem" role="alert">
          The camera stopped. You can open it again.
        </p>
      )}
      {streams.others > 0 && <OtherStreams streams={streams} />}
      <div className="actions">
        {watching ? (
          <button
            type="button"
            onClick={() => setUrl(null)}
            aria-label={`Hide camera of ${name}`}
          >
            Hide camera
          </button>
        ) : (
          <button
            type="button"
            onClick={show}
            aria-disabled={blocked !== null}
            aria-label={`Show camera of ${name}`}
          >
            Show camera
          </button>
        )}
      </div>
      {streams.used !== null && (
        <p className="quiet">
          Camera streams in use: {streams.used}
          {streams.limit !== null && ` of ${streams.limit}`}
        </p>
      )}
    </section>
  );
}

function OtherStreams({ streams }: Pick<Camera, "streams">): ReactElement {
  const { others, limit } = streams;
  const full = limit !== null && others >= limit;
  return (
    <p className="notice">
      {others === 1
        ? "One camera stream is not from ResinHelm. "
        : `${others} camera streams are not from ResinHelm. `}
      If no other program shows the camera, it is stuck, and only switching the
      printer off and on frees it.
      {!full && " You can still open the camera."}
    </p>
  );
}

function Picture(props: {
  url: string;
  name: string;
  onFailed: () => void;
}): ReactElement {
  // Taking the picture off the page doesn't end its download in every browser,
  // and the camera stays open until it ends.
  const ref = useCallback((image: HTMLImageElement | null) => {
    return () => image?.removeAttribute("src");
  }, []);
  return (
    <img
      ref={ref}
      src={props.url}
      alt={`Live view of ${props.name}`}
      onError={props.onFailed}
    />
  );
}

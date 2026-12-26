import Type from "typebox";
import { MAX_NAME_LENGTH, MAX_PASSWORD_LENGTH } from "./limits.ts";

// The service checks requests and writes responses with these schemas, and
// docs/openapi.json is made from them. A title makes a named schema there.

function nullable<T extends Type.TSchema>(schema: T) {
  return Type.Union([schema, Type.Null()]);
}

/** Response of GET /api/v1/health. */
export const Health = Type.Object(
  { status: Type.Literal("ok") },
  { title: "Health" },
);
export type Health = Type.Static<typeof Health>;

export const PrinterState = Type.Enum(
  [
    "offline",
    "not_ready",
    "idle",
    "preparing",
    "preheating",
    "printing",
    "pausing",
    "paused",
    "stopping",
    "stopped",
    "complete",
    "transferring",
    "checking_file",
    "cleaning_or_testing",
    "error",
    "unknown",
  ],
  {
    title: "PrinterState",
    description:
      "What the printer is doing. `unknown` means it reported something that ResinHelm doesn't recognise.",
  },
);
export type PrinterState = Type.Static<typeof PrinterState>;

export const PrinterError = Type.Enum(
  [
    "file_check_failed",
    "file_read_failed",
    "resolution_mismatch",
    "format_mismatch",
    "model_mismatch",
    "unknown",
  ],
  {
    title: "PrinterError",
    description:
      "Why a print could not go on. `unknown` means a code that ResinHelm doesn't recognise.",
  },
);
export type PrinterError = Type.Static<typeof PrinterError>;

export const CameraState = Type.Enum(
  ["off", "starting", "live", "waiting", "closing"],
  {
    title: "CameraState",
    description:
      "What our own stream is doing. `waiting` means that someone watches, but no picture arrives at the moment.",
  },
);
export type CameraState = Type.Static<typeof CameraState>;

export const CameraBlocked = Type.Enum(
  [
    "checking",
    "ffmpeg_missing",
    "first_layers",
    "printer_not_ready",
    "streams_in_use",
  ],
  {
    title: "CameraBlocked",
    description:
      "Why the camera can't be opened now. `first_layers`: opening it early in a print can jam it. `streams_in_use`: the printer allows no more streams, and when no other program shows the camera, only switching the printer off and on helps. `checking`: a stream has just failed, and the printer hasn't told yet whether it still counts.",
  },
);
export type CameraBlocked = Type.Static<typeof CameraBlocked>;

export const Camera = Type.Object(
  {
    state: CameraState,
    blocked: nullable(CameraBlocked),
    streams: Type.Object(
      {
        used: nullable(Type.Number()),
        limit: nullable(Type.Number()),
        others: Type.Number({
          description:
            "How many aren't ours. Each belongs to another program, or is stuck until the printer is switched off and on.",
        }),
      },
      { description: "The streams that the printer counts, and allows." },
    ),
  },
  { title: "Camera" },
);
export type Camera = Type.Static<typeof Camera>;

export const PrintJob = Type.Object(
  {
    fileName: nullable(Type.String()),
    layer: nullable(Type.Number({ description: "The current layer." })),
    totalLayers: nullable(Type.Number()),
    progress: nullable(
      Type.Number({ description: "From 0 to 1, by layers.", minimum: 0 }),
    ),
    estimatedRemainingMs: nullable(
      Type.Number({
        description:
          "The printer's own estimate, in milliseconds. It can be far off, so show it as an estimate.",
      }),
    ),
  },
  { title: "PrintJob" },
);
export type PrintJob = Type.Static<typeof PrintJob>;

export const Printer = Type.Object(
  {
    id: Type.String({
      description: "Stays the same for as long as it is saved.",
    }),
    name: Type.String(),
    address: Type.String({ description: "The IPv4 address." }),
    model: nullable(Type.String()),
    firmware: nullable(Type.String()),
    online: Type.Boolean({
      description:
        "False when the printer doesn't answer. The other values are then the last ones known.",
    }),
    state: PrinterState,
    lastUpdated: nullable(
      Type.String({
        format: "date-time",
        description:
          "When the printer last reported its status. Null if it hasn't since the service started.",
      }),
    ),
    job: nullable(PrintJob),
    temperatures: Type.Object(
      {
        tank: nullable(Type.Number()),
        tankTarget: nullable(Type.Number()),
        uvLed: nullable(Type.Number()),
      },
      { description: "In °C." },
    ),
    error: nullable(PrinterError),
    releaseFilm: Type.Object(
      { used: nullable(Type.Number()), limit: nullable(Type.Number()) },
      { description: "How often the release film was used, and its limit." },
    ),
    camera: Type.Union([Camera, Type.Null()], {
      description: "Null when it has none, or hasn't told yet.",
    }),
    diagnostics: Type.Record(Type.String(), Type.Unknown(), {
      description:
        "Raw values from the printer, for finding problems. They can change at any time, so don't build on them.",
    }),
  },
  { title: "Printer" },
);
export type Printer = Type.Static<typeof Printer>;

/** Response of GET /api/v1/printers, and the data of every live update. */
export const PrinterList = Type.Object(
  { printers: Type.Array(Printer) },
  { title: "PrinterList" },
);
export type PrinterList = Type.Static<typeof PrinterList>;

export const AddPrinter = Type.Object(
  {
    address: Type.String({
      description: "An IPv4 address on a private network.",
    }),
  },
  { title: "AddPrinter" },
);
export type AddPrinter = Type.Static<typeof AddPrinter>;

export const RenamePrinter = Type.Object(
  { name: Type.String({ minLength: 1, maxLength: MAX_NAME_LENGTH }) },
  { title: "RenamePrinter" },
);
export type RenamePrinter = Type.Static<typeof RenamePrinter>;

export const FoundPrinters = Type.Object(
  {
    printers: Type.Array(
      Type.Object({
        address: Type.String(),
        name: nullable(Type.String()),
        model: nullable(Type.String()),
        printerId: nullable(
          Type.String({
            description:
              "The saved printer's ID. Null if it hasn't been added.",
          }),
        ),
      }),
    ),
  },
  { title: "FoundPrinters" },
);
export type FoundPrinters = Type.Static<typeof FoundPrinters>;

/** Response of GET and POST /api/v1/session. */
export const Session = Type.Object(
  {
    loginRequired: Type.Boolean({
      description: "False when no password is set, so nobody needs to log in.",
    }),
  },
  { title: "Session" },
);
export type Session = Type.Static<typeof Session>;

export const LogIn = Type.Object(
  { password: Type.String({ maxLength: MAX_PASSWORD_LENGTH }) },
  { title: "LogIn" },
);
export type LogIn = Type.Static<typeof LogIn>;

const tokenFields = {
  id: Type.String({ description: "For revoking it. Not a secret." }),
  name: Type.String(),
  createdAt: Type.String({ format: "date-time" }),
};

export const ApiToken = Type.Object(tokenFields, { title: "ApiToken" });
export type ApiToken = Type.Static<typeof ApiToken>;

export const ApiTokenList = Type.Object(
  { tokens: Type.Array(ApiToken) },
  { title: "ApiTokenList" },
);
export type ApiTokenList = Type.Static<typeof ApiTokenList>;

export const CreateToken = Type.Object(
  { name: Type.String({ minLength: 1, maxLength: MAX_NAME_LENGTH }) },
  { title: "CreateToken" },
);
export type CreateToken = Type.Static<typeof CreateToken>;

export const NewApiToken = Type.Object(
  {
    ...tokenFields,
    token: Type.String({ description: "The secret. It isn't shown again." }),
  },
  { title: "NewApiToken" },
);
export type NewApiToken = Type.Static<typeof NewApiToken>;

export const ApiError = Type.Object(
  {
    code: Type.Enum([
      "address_not_allowed",
      "camera_not_available",
      "internal_error",
      "invalid_name",
      "invalid_request",
      "login_required",
      "no_password_set",
      "no_printer_found",
      "not_found",
      "not_running",
      "origin_not_allowed",
      "password_login_required",
      "search_failed",
      "too_many_attempts",
      "unknown_printer",
      "unknown_token",
      "wrong_password",
    ]),
    message: Type.String({ description: "For showing to a person." }),
  },
  { title: "ApiError" },
);
export type ApiError = Type.Static<typeof ApiError>;

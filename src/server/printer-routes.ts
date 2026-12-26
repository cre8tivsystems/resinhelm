import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import Type from "typebox";
import {
  AddPrinter,
  ApiError,
  FoundPrinters,
  Printer,
  PrinterList,
  RenamePrinter,
} from "../shared/api.ts";
import type { AppOptions } from "./app.ts";
import type { CameraView } from "./camera/camera.ts";
import { COMMON_ERRORS } from "./errors.ts";
import { LiveUpdates } from "./live-updates.ts";
import {
  type Printer as RegisteredPrinter,
  RegistryError,
} from "./printers/printer-registry.ts";

const PrinterId = Type.Object({ id: Type.String() });
type PrinterId = Type.Static<typeof PrinterId>;

declare module "fastify" {
  /** For the OpenAPI file. Fastify itself ignores these. */
  interface FastifySchema {
    summary?: string;
    description?: string;
  }
}

/** Adds the routes for printers, their cameras, discovery and live updates. */
export function addPrinterRoutes(
  app: FastifyInstance,
  { registry, cameras, access }: AppOptions,
): void {
  const view = (printer: RegisteredPrinter): Printer =>
    toApi(printer, cameras.view(printer.id));
  const list = (): PrinterList => ({ printers: registry.list().map(view) });

  /** For answers that never end. Ends them with the login or token. */
  const endWithLogin = (request: FastifyRequest, reply: FastifyReply) => {
    if (request.caller === null) return;
    const stop = access.onEnded(request.caller, () => reply.raw.destroy());
    reply.raw.on("close", stop);
  };

  app.get(
    "/api/v1/printers",
    {
      schema: {
        summary: "List printers with their current status",
        response: { 200: PrinterList, ...COMMON_ERRORS },
      },
    },
    async () => list(),
  );

  app.post<{ Body: AddPrinter }>(
    "/api/v1/printers",
    {
      schema: {
        summary: "Add a printer by IP address",
        description:
          "The printer must be switched on. Answers 201 when it was added, and 200 when it was already saved. In that case its address is updated.",
        body: AddPrinter,
        response: {
          200: Printer,
          201: Printer,
          422: ApiError,
          503: ApiError,
          ...COMMON_ERRORS,
        },
      },
    },
    async (request, reply) => {
      const { printer, created } = await registry.add(request.body.address);
      reply.code(created ? 201 : 200);
      return view(printer);
    },
  );

  app.patch<{ Params: PrinterId; Body: RenamePrinter }>(
    "/api/v1/printers/:id",
    {
      schema: {
        summary: "Rename a printer",
        params: PrinterId,
        body: RenamePrinter,
        response: {
          200: Printer,
          404: ApiError,
          503: ApiError,
          ...COMMON_ERRORS,
        },
      },
    },
    async (request) =>
      view(registry.rename(request.params.id, request.body.name)),
  );

  app.delete<{ Params: PrinterId }>(
    "/api/v1/printers/:id",
    {
      schema: {
        summary: "Remove a printer",
        params: PrinterId,
        response: {
          204: Type.Null(),
          404: ApiError,
          503: ApiError,
          ...COMMON_ERRORS,
        },
      },
    },
    async (request, reply) => {
      registry.remove(request.params.id);
      reply.code(204);
    },
  );

  app.get<{ Params: PrinterId }>(
    "/api/v1/printers/:id/camera",
    {
      // It would open the camera.
      exposeHeadRoute: false,
      schema: {
        summary: "Watch the camera",
        description:
          "Never ends. Sends a JPEG picture about 15 times a second, as `multipart/x-mixed-replace`, which browsers show in an `<img>`. All viewers of a printer share one stream, which closes when the last one leaves. Answers 409 when the camera can't be opened now, and the printer's `camera.blocked` tells why.",
        params: PrinterId,
        response: {
          200: {
            content: {
              "multipart/x-mixed-replace": { schema: Type.String() },
            },
          },
          404: ApiError,
          409: ApiError,
          ...COMMON_ERRORS,
        },
      },
    },
    (request, reply) => {
      if (!cameras.show(request.params.id, reply.raw)) {
        throw new RegistryError(
          "unknown_printer",
          "This printer is not saved, or has no camera.",
        );
      }
      endWithLogin(request, reply);
      // Only now: until here, a failure still gets a normal answer.
      reply.hijack();
    },
  );

  app.post(
    "/api/v1/discovery",
    {
      schema: {
        summary: "Search the network for printers",
        description:
          "Takes about 5 seconds. Doesn't add the printers that it finds.",
        response: { 200: FoundPrinters, 503: ApiError, ...COMMON_ERRORS },
      },
    },
    async (): Promise<FoundPrinters> => {
      const found = await registry.discover();
      return {
        printers: found.map(({ savedId, ...printer }) => ({
          ...printer,
          printerId: savedId,
        })),
      };
    },
  );

  const updates = new LiveUpdates({ read: () => JSON.stringify(list()) });
  const unsubscribe = [
    registry.onChange(() => updates.changed()),
    cameras.onChange(() => updates.changed()),
  ];
  app.addHook("preClose", async () => {
    for (const stop of unsubscribe) stop();
    updates.close();
    await cameras.stop();
  });
  app.get(
    "/api/v1/events",
    {
      // It would never end.
      exposeHeadRoute: false,
      schema: {
        summary: "Follow every change",
        description:
          "Server-sent events. Each `printers` event has a PrinterList as its data: all printers, not only what changed. The first one comes at once, so a client that reconnects is up to date again.",
        response: {
          200: {
            content: { "text/event-stream": { schema: Type.String() } },
          },
          ...COMMON_ERRORS,
        },
      },
    },
    (request, reply) => {
      updates.add(reply.raw);
      endWithLogin(request, reply);
      // Only now: until here, a failure still gets a normal answer.
      reply.hijack();
    },
  );
}

/** Leaves out the mainboard ID, which only we need. */
function toApi(
  { id, name, address, snapshot }: RegisteredPrinter,
  camera: CameraView | null,
): Printer {
  const { fileName, layer, totalLayers, progress, estimatedRemainingMs } =
    snapshot;
  return {
    id,
    name,
    address,
    model: snapshot.model,
    firmware: snapshot.firmware,
    online: snapshot.state !== "offline",
    state: snapshot.state,
    lastUpdated: snapshot.lastUpdated?.toISOString() ?? null,
    job:
      fileName === null && layer === null
        ? null
        : { fileName, layer, totalLayers, progress, estimatedRemainingMs },
    temperatures: snapshot.temperatures,
    error: snapshot.error,
    releaseFilm: snapshot.releaseFilm,
    camera,
    diagnostics: snapshot.diagnostics,
  };
}

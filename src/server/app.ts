import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type RouteOptions,
} from "fastify";
import { type ApiError, Health } from "../shared/api.ts";
import { isOwnOrigin } from "./origin.ts";
import { addPrinterRoutes, COMMON_ERRORS } from "./printer-routes.ts";
import {
  type PrinterRegistry,
  RegistryError,
  type RegistryErrorCode,
} from "./printers/printer-registry.ts";

export interface AppOptions {
  registry: PrinterRegistry;
  /** Write logs to standard output. */
  logger?: boolean;
  /** Called for every route, to describe the API. */
  onRoute?: (route: RouteOptions) => void;
}

const STATUS_CODES: Record<RegistryErrorCode, number> = {
  address_not_allowed: 400,
  invalid_name: 400,
  no_printer_found: 422,
  not_running: 503,
  search_failed: 503,
  unknown_printer: 404,
};

/** Builds the API without starting it. */
export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    // A number is not a name. By default it would be turned into one.
    ajv: { customOptions: { coerceTypes: false } },
  });
  if (options.onRoute !== undefined) app.addHook("onRoute", options.onRoute);

  app.addHook("onRequest", async (request, reply) => {
    if (isOwnOrigin(request.headers.host, request.headers.origin)) return;
    const error: ApiError = {
      code: "origin_not_allowed",
      message: "Other websites can't use this service.",
    };
    return reply.code(403).send(error);
  });

  // Our page needs nothing from elsewhere, and no other website may show it in
  // a frame, where it could trick someone into clicking a button.
  app.addHook("onSend", async (_request, reply) => {
    reply.headers({
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof RegistryError) {
      const { code, message } = error;
      return reply.code(STATUS_CODES[code]).send({ code, message });
    }
    const status = error.statusCode ?? 500;
    if (status < 500) {
      const { message } = error;
      return reply.code(status).send({ code: "invalid_request", message });
    }
    request.log.error(error);
    return reply.code(500).send({
      code: "internal_error",
      message: "Something went wrong. The service's log has the details.",
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    const error: ApiError = { code: "not_found", message: "Nothing is here." };
    return reply.code(404).send(error);
  });

  app.get(
    "/api/v1/health",
    {
      schema: {
        summary: "Check that the service runs",
        response: { 200: Health, ...COMMON_ERRORS },
      },
    },
    async (): Promise<Health> => ({ status: "ok" }),
  );
  addPrinterRoutes(app, options.registry);

  return app;
}

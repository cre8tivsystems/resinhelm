import Fastify, { type FastifyInstance } from "fastify";
import { Health } from "../shared/api.ts";

export interface AppOptions {
  /** Write logs to standard output. */
  logger?: boolean;
}

/** Builds the API without starting it. */
export function buildApp(options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });

  app.get(
    "/api/v1/health",
    { schema: { response: { 200: Health } } },
    async (): Promise<Health> => ({ status: "ok" }),
  );

  return app;
}

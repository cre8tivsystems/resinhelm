import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { Health } from "../shared/api.ts";

export interface AppOptions {
  /** Absolute path of the built web page. Leave out to serve only the API. */
  webRoot?: string;
  /** Write logs to standard output. */
  logger?: boolean;
}

/** Builds the service without starting it. */
export function buildApp(options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });

  app.get(
    "/api/v1/health",
    { schema: { response: { 200: Health } } },
    async (): Promise<Health> => ({ status: "ok" }),
  );

  if (options.webRoot !== undefined) {
    app.register(fastifyStatic, { root: options.webRoot });
  }

  return app;
}

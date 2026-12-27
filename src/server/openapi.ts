import type { RouteOptions } from "fastify";
import { Access } from "./access/access.ts";
import { SESSION_COOKIE } from "./access/access-routes.ts";
import { buildApp } from "./app.ts";
import { Cameras } from "./camera/cameras.ts";
import { PrinterRegistry } from "./printers/printer-registry.ts";
import { sdcp3Protocol } from "./printers/sdcp3.ts";

type Json = Record<string, unknown>;

const RESPONSES: Record<string, string> = {
  200: "Done",
  201: "Added",
  204: "Removed",
  400: "The request is not valid",
  401: "Log in first, or the password or token is wrong",
  403: "The request came from another website, or used a token where only a login is accepted",
  404: "There is no such printer or token",
  "4xx": "The request is not valid in another way",
  422: "No printer answered",
  429: "Too many attempts",
  500: "Something went wrong in the service",
  503: "Not possible at the moment",
};

/** What status 409 means, which differs by path. */
const CONFLICTS: Record<string, string> = {
  "/api/v1/session": "No password is set",
  "/api/v1/tokens": "No password is set",
  "/api/v1/printers/:id/camera": "The camera can't be opened now",
};

/** Describes the API from the routes that the service really has. */
export async function buildOpenApi(): Promise<Json> {
  const routes: RouteOptions[] = [];
  // Never started, so it reads no files and contacts no printers.
  const registry = new PrinterRegistry({
    dataFolder: "",
    protocol: sdcp3Protocol(),
  });
  const app = buildApp({
    registry,
    cameras: new Cameras({ registry }),
    access: new Access(""),
    onRoute: (route) => routes.push(route),
  });
  await app.ready();
  await app.close();

  const schemas: Json = {};
  const paths: Record<string, Json> = {};
  for (const route of routes) {
    if (route.method === "HEAD") continue;
    const path = route.url.replace(/:(\w+)/g, "{$1}");
    paths[path] ??= {};
    paths[path][String(route.method).toLowerCase()] = operation(route, schemas);
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "ResinHelm",
      version: "1",
      description:
        "Monitor networked resin printers. New fields and new states can be added at any time, so ignore what you don't know.",
      license: { name: "MIT", identifier: "MIT" },
    },
    servers: [{ url: "http://127.0.0.1:4780" }],
    paths,
    // Any one of these. The last means none, for when no password is set.
    security: [{ token: [] }, { session: [] }, {}],
    components: {
      schemas,
      securitySchemes: {
        token: { type: "http", scheme: "bearer" },
        session: { type: "apiKey", in: "cookie", name: SESSION_COOKIE },
      },
    },
  };
}

function operation(route: RouteOptions, schemas: Json): Json {
  const schema = (route.schema ?? {}) as Json & {
    params?: { properties: Json };
    response?: Record<string, Json>;
  };
  const responses = Object.entries(schema.response ?? {}).map(
    ([status, body]) => {
      const description =
        status === "409" ? CONFLICTS[route.url] : RESPONSES[status];
      if (description === undefined) {
        throw new Error(`Describe ${status} of ${route.url} in openapi.ts`);
      }
      return [status.toUpperCase(), { description, ...content(body, schemas) }];
    },
  );
  return {
    summary: schema.summary,
    description: schema.description,
    security: route.config?.open ? [] : undefined,
    parameters: Object.entries(schema.params?.properties ?? {}).map(
      ([name, value]) => ({ name, in: "path", required: true, schema: value }),
    ),
    requestBody: schema.body && {
      required: true,
      ...content(schema.body as Json, schemas),
    },
    responses: Object.fromEntries(responses),
  };
}

function content(body: Json, schemas: Json): Json {
  if (body.type === "null") return {};
  if (body.content !== undefined) return { content: body.content };
  return {
    content: { "application/json": { schema: named(body, schemas) } },
  };
}

/** Moves every schema with a title to the shared list, and refers to it. */
function named(value: unknown, schemas: Json): unknown {
  if (Array.isArray(value)) return value.map((item) => named(item, schemas));
  if (typeof value !== "object" || value === null) return value;
  const { title, ...rest } = value as Json;
  const result = Object.fromEntries(
    Object.entries(rest).map(([key, item]) => [key, named(item, schemas)]),
  );
  if (typeof title !== "string") return result;
  schemas[title] = result;
  return { $ref: `#/components/schemas/${title}` };
}

/** The text of docs/openapi.json. */
export async function openApiText(): Promise<string> {
  return `${JSON.stringify(await buildOpenApi(), null, 2)}\n`;
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import Type from "typebox";
import {
  ApiError,
  type ApiToken,
  ApiTokenList,
  CreateToken,
  LogIn,
  NewApiToken,
  Session,
} from "../../shared/api.ts";
import { COMMON_ERRORS, OPEN_ERRORS } from "../errors.ts";
import { type Access, type Caller, SESSION_MS } from "./access.ts";

export const SESSION_COOKIE = "resinhelm_session";

const TokenId = Type.Object({ id: Type.String() });
type TokenId = Type.Static<typeof TokenId>;

declare module "fastify" {
  interface FastifyContextConfig {
    /** Anyone may use this route. All others need a login, if one is set up. */
    open?: boolean;
  }
  interface FastifyRequest {
    /** Null when no login is needed. */
    caller: Caller | null;
  }
}

/** Refuses every request without a login or token, except on open routes. */
export function requireLogin(app: FastifyInstance, access: Access): void {
  app.decorateRequest("caller", null);
  app.addHook("onRequest", async (request, reply) => {
    if (!access.loginRequired) return;
    request.caller = findCaller(access, request);
    if (request.caller !== null || request.routeOptions.config?.open) return;
    const error: ApiError = {
      code: "login_required",
      message: "Log in first.",
    };
    return reply.code(401).send(error);
  });
}

function findCaller(access: Access, request: FastifyRequest): Caller | null {
  const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? "");
  if (token?.[1] !== undefined) return access.findToken(token[1]);
  for (const cookie of (request.headers.cookie ?? "").split(";")) {
    const [name, value] = cookie.trim().split("=");
    if (name !== SESSION_COOKIE || value === undefined) continue;
    const session = access.findSession(value);
    if (session !== null) return session;
  }
  return null;
}

function setCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  value: string,
  seconds: number,
): void {
  // Behind an HTTPS proxy only the browser's origin shows that it uses HTTPS.
  const secure = request.headers.origin?.startsWith("https:") ? "; Secure" : "";
  reply.header(
    "Set-Cookie",
    `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${secure}`,
  );
}

/** Adds the routes for logging in and out, and for API tokens. */
export function addAccessRoutes(app: FastifyInstance, access: Access): void {
  const session = (): Session => ({ loginRequired: access.loginRequired });

  app.get(
    "/api/v1/session",
    {
      schema: {
        summary: "Check whether you are logged in",
        description: "Answers 401 when you need to log in first.",
        response: { 200: Session, ...COMMON_ERRORS },
      },
    },
    async () => session(),
  );

  app.post<{ Body: LogIn }>(
    "/api/v1/session",
    {
      config: { open: true },
      bodyLimit: 4096,
      schema: {
        summary: "Log in",
        description:
          "For browsers: sets a cookie that lasts 14 days, or until the service restarts. Other software should use an API token.",
        body: LogIn,
        response: {
          200: Session,
          401: ApiError,
          409: ApiError,
          429: ApiError,
          ...OPEN_ERRORS,
        },
      },
    },
    async (request, reply) => {
      const secret = await access.logIn(request.body.password, request.ip);
      setCookie(request, reply, secret, SESSION_MS / 1000);
      return session();
    },
  );

  app.delete(
    "/api/v1/session",
    {
      schema: {
        summary: "Log out",
        description: "Also ends the live updates of this login.",
        response: { 204: Type.Null(), ...COMMON_ERRORS },
      },
    },
    async (request, reply) => {
      if (request.caller?.kind === "session") access.logOut(request.caller.id);
      setCookie(request, reply, "", 0);
      reply.code(204);
    },
  );

  // Otherwise someone with a token could make another one, which would keep
  // working after the first is revoked.
  const refuseTokens = async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.caller?.kind !== "token") return;
    const error: ApiError = {
      code: "password_login_required",
      message: "API tokens can't manage API tokens. Log in with the password.",
    };
    return reply.code(403).send(error);
  };

  app.get(
    "/api/v1/tokens",
    {
      onRequest: refuseTokens,
      schema: {
        summary: "List API tokens",
        description: "Needs a login with the password.",
        response: { 200: ApiTokenList, ...COMMON_ERRORS },
      },
    },
    async (): Promise<ApiTokenList> => ({
      tokens: access.listTokens().map(toApi),
    }),
  );

  app.post<{ Body: CreateToken }>(
    "/api/v1/tokens",
    {
      onRequest: refuseTokens,
      schema: {
        summary: "Create an API token",
        description:
          "Needs a login with the password. The answer is the only time the token is shown. Send it as `Authorization: Bearer <token>`.",
        body: CreateToken,
        response: { 201: NewApiToken, 409: ApiError, ...COMMON_ERRORS },
      },
    },
    async (request, reply): Promise<NewApiToken> => {
      const { token, secret } = access.createToken(request.body.name);
      reply.code(201);
      return { ...toApi(token), token: secret };
    },
  );

  app.delete<{ Params: TokenId }>(
    "/api/v1/tokens/:id",
    {
      onRequest: refuseTokens,
      schema: {
        summary: "Revoke an API token",
        description:
          "Needs a login with the password. Also ends the live updates that use the token.",
        params: TokenId,
        response: { 204: Type.Null(), 404: ApiError, ...COMMON_ERRORS },
      },
    },
    async (request, reply) => {
      access.revokeToken(request.params.id);
      reply.code(204);
    },
  );
}

function toApi({ id, name, createdAt }: ApiToken): ApiToken {
  return { id, name, createdAt };
}

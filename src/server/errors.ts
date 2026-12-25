import { ApiError } from "../shared/api.ts";

/** Every route can get a malformed request, refuse the origin or fail. */
export const OPEN_ERRORS = {
  400: ApiError,
  403: ApiError,
  "4xx": ApiError,
  500: ApiError,
};

/** For routes that need a login, if one is set up. */
export const COMMON_ERRORS = { ...OPEN_ERRORS, 401: ApiError };

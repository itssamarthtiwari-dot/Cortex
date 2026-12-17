import { AppError, toErrorResponse } from "./errors";

type Handler<P> = (req: Request, ctx: { params: P }) => Promise<Response> | Response;

/**
 * Wraps a route handler so thrown AppErrors / Zod errors become the documented
 * JSON error envelope. `params` is awaited because Next.js 15 provides it as a
 * Promise. Keeping handlers as plain `(Request) => Response` functions makes
 * them directly testable without a running Next.js server.
 */
export function route<P extends Record<string, string> = Record<string, never>>(handler: Handler<P>) {
  // The context parameter is typed as non-optional so Next.js's generated route
  // checks accept it; the runtime guard keeps direct handler invocation in
  // tests (no context) working.
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    try {
      const params = (ctx && ctx.params ? await ctx.params : {}) as P;
      return await handler(req, { params });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

/** Method guard for routes that only implement some verbs. */
export function methodNotAllowed(): never {
  throw new AppError(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
}

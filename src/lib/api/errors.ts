import { ZodError } from "zod";
import { json } from "./response";

/** An error with a safe, client-facing message, HTTP status and stable code. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type ErrorDetail = { path: string; message: string };

export function errorPayload(code: string, message: string, details?: unknown) {
  return {
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
    },
  };
}

export function zodIssues(error: ZodError): ErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((segment) => String(segment)).join("."),
    message: issue.message,
  }));
}

/**
 * Converts any thrown value into the documented error envelope. Unknown errors
 * are logged server-side and reported as a generic 500 (no internals leaked).
 */
export function toErrorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    return json(errorPayload(error.code, error.message, error.details), { status: error.status });
  }
  if (error instanceof ZodError) {
    return json(
      errorPayload("VALIDATION_ERROR", "Request validation failed.", zodIssues(error)),
      { status: 400 },
    );
  }
  if (error instanceof SyntaxError) {
    return json(errorPayload("INVALID_JSON", "Request body must be valid JSON."), { status: 400 });
  }
  console.error("[cortex] Unhandled API error:", error);
  return json(errorPayload("INTERNAL_ERROR", "Something went wrong on our side."), { status: 500 });
}

export const Errors = {
  validation(message = "Request validation failed.", details?: unknown) {
    return new AppError(400, "VALIDATION_ERROR", message, details);
  },
  invalidJson(message = "Request body must be valid JSON.") {
    return new AppError(400, "INVALID_JSON", message);
  },
  unauthenticated(message = "Sign in to continue.") {
    return new AppError(401, "UNAUTHENTICATED", message);
  },
  forbidden(message = "You do not have permission to perform this action.") {
    return new AppError(403, "FORBIDDEN", message);
  },
  notFound(message = "Not found.") {
    return new AppError(404, "NOT_FOUND", message);
  },
  conflict(code: string, message: string, details?: unknown) {
    return new AppError(409, code, message, details);
  },
  payloadTooLarge(message = "Request body is too large.") {
    return new AppError(413, "PAYLOAD_TOO_LARGE", message);
  },
  unsupportedMediaType(message = "Unsupported media type.") {
    return new AppError(415, "UNSUPPORTED_MEDIA_TYPE", message);
  },
  unprocessable(code: string, message: string, details?: unknown) {
    return new AppError(422, code, message, details);
  },
  rateLimited(message: string, details?: unknown) {
    return new AppError(429, "RATE_LIMITED", message, details);
  },
  serviceUnavailable(code: string, message: string, details?: unknown) {
    return new AppError(503, code, message, details);
  },
  badGateway(code: string, message: string, details?: unknown) {
    return new AppError(502, code, message, details);
  },
};

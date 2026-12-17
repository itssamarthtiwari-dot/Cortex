/**
 * Shared browser-side API transport for Cortex.
 *
 * Keep endpoint-specific request/response types next to the feature that owns
 * them. This module only standardises credentials, JSON handling and errors.
 */

export type ApiQuery = Record<
  string,
  string | number | boolean | null | undefined
>;

export interface ApiRequestOptions
  extends Omit<RequestInit, "body" | "headers"> {
  body?: unknown;
  headers?: HeadersInit;
  query?: ApiQuery;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(
    message: string,
    status: number,
    options: { code?: string; details?: unknown } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = options.code;
    this.details = options.details;
  }
}

function buildUrl(path: string, query?: ApiQuery): string {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error("Cortex API paths must be absolute paths beginning with one slash.");
  }

  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }

  const search = params.toString();
  return `/api${path}${search ? `?${search}` : ""}`;
}

async function readResponse(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return response.json();
  }

  const text = await response.text();
  return text || undefined;
}

function toApiError(payload: unknown, response: Response): ApiError {
  if (payload && typeof payload === "object") {
    const data = payload as {
      error?: { message?: unknown; code?: unknown; details?: unknown } | string;
      message?: unknown;
      code?: unknown;
      details?: unknown;
    };

    const nested = typeof data.error === "object" && data.error !== null
      ? data.error
      : undefined;
    const message =
      (typeof nested?.message === "string" && nested.message) ||
      (typeof data.error === "string" && data.error) ||
      (typeof data.message === "string" && data.message) ||
      response.statusText ||
      "The request could not be completed.";

    const code =
      (typeof nested?.code === "string" && nested.code) ||
      (typeof data.code === "string" && data.code) ||
      undefined;

    return new ApiError(message, response.status, {
      code,
      details: nested?.details ?? data.details,
    });
  }

  return new ApiError(
    typeof payload === "string" && payload
      ? payload
      : response.statusText || "The request could not be completed.",
    response.status,
  );
}

/**
 * Send a same-origin request to a Cortex API route.
 * Cookies are included so cookie-based sessions work without exposing tokens
 * to client-side JavaScript.
 */
export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { body, headers: inputHeaders, query, ...requestOptions } = options;
  const headers = new Headers(inputHeaders);
  headers.set("Accept", "application/json");

  let requestBody: BodyInit | undefined;

  if (body instanceof FormData || body instanceof Blob) {
    requestBody = body;
  } else if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    requestBody = JSON.stringify(body);
  }

  const response = await fetch(buildUrl(path, query), {
    ...requestOptions,
    method: requestOptions.method ?? (requestBody ? "POST" : "GET"),
    headers,
    body: requestBody,
    credentials: "same-origin",
    cache: requestOptions.cache ?? "no-store",
  });

  const payload = await readResponse(response);

  if (!response.ok) {
    throw toApiError(payload, response);
  }

  return payload as T;
}

export const cortexApi = {
  get<T>(path: string, options: Omit<ApiRequestOptions, "body" | "method"> = {}) {
    return apiRequest<T>(path, { ...options, method: "GET" });
  },
  post<T>(path: string, body?: unknown, options: Omit<ApiRequestOptions, "body" | "method"> = {}) {
    return apiRequest<T>(path, { ...options, body, method: "POST" });
  },
  patch<T>(path: string, body?: unknown, options: Omit<ApiRequestOptions, "body" | "method"> = {}) {
    return apiRequest<T>(path, { ...options, body, method: "PATCH" });
  },
  delete<T>(path: string, options: Omit<ApiRequestOptions, "body" | "method"> = {}) {
    return apiRequest<T>(path, { ...options, method: "DELETE" });
  },
};

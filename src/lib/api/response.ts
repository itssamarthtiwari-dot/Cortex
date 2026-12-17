export type JsonInit = {
  status?: number;
  headers?: Record<string, string>;
};

/** JSON response with no-store caching (all API data is per-user / live). */
export function json(data: unknown, init: JsonInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers,
  });
}

export function noContent(headers?: Record<string, string>): Response {
  const h = new Headers(headers);
  h.set("Cache-Control", "no-store");
  return new Response(null, { status: 204, headers: h });
}

export function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

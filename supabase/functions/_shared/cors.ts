const DEFAULT_ALLOWED_HEADERS =
  "authorization, x-client-info, apikey, content-type, x-commentum-client";
const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";

function resolveAllowedOrigin(req?: Request): { origin: string; vary: boolean } {
  const configured = Deno.env.get("ALLOWED_ORIGINS")
    ?.split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  if (!configured || configured.length === 0 || configured.includes("*")) {
    return { origin: "*", vary: false };
  }

  const reqOrigin = req?.headers.get("Origin");
  if (reqOrigin && configured.includes(reqOrigin)) {
    return { origin: reqOrigin, vary: true };
  }

  return { origin: configured[0], vary: true };
}

export function getCorsHeaders(req?: Request): Record<string, string> {
  const { origin, vary } = resolveAllowedOrigin(req);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": DEFAULT_ALLOWED_HEADERS,
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
  };
  if (vary) {
    headers["Vary"] = "Origin";
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return headers;
}

export function handleCors(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: getCorsHeaders(req) });
  }
  return null;
}

export function jsonResponse(
  data: unknown,
  status = 200,
  req?: Request,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
  });
}

export function errorResponse(
  message: string,
  status = 400,
  req?: Request,
): Response {
  return jsonResponse({ error: message }, status, req);
}

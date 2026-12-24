import { verifyJwt, type JwtPayload } from "./jwt.ts";
import { getSupabaseClient } from "./db.ts";
import { errorResponse } from "./cors.ts";

export interface AuthContext {
  userId: string;
  sessionId: string;
  provider: string;
  role: string;
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7).trim() || null;
  }

  const cookie = req.headers.get("Cookie");
  return cookie?.match(/(^|;)\s*auth_token\s*=\s*([^;]+)/)?.[2] || null;
}

async function resolveSession(
  payload: JwtPayload,
): Promise<{ context?: AuthContext; error?: string; status?: number }> {
  const db = getSupabaseClient();
  const { data: session, error } = await db
    .from("sessions")
    .select("id, user_id, revoked, expires_at, user:users(id, is_banned, role)")
    .eq("id", payload.sid)
    .maybeSingle();

  if (error || !session) {
    return { error: "Session not found", status: 401 };
  }
  if (session.revoked) {
    return { error: "Session revoked", status: 401 };
  }
  if (new Date(session.expires_at) < new Date()) {
    return { error: "Session expired", status: 401 };
  }

  const user = Array.isArray(session.user) ? session.user[0] : session.user;
  if (!user || user.id !== payload.sub) {
    return { error: "User not found", status: 401 };
  }
  if (user.is_banned) {
    return { error: "User is banned", status: 403 };
  }

  return {
    context: {
      userId: payload.sub,
      sessionId: payload.sid,
      provider: payload.provider,
      role: user.role,
    },
  };
}

export async function authenticate(req: Request): Promise<AuthContext | Response> {
  const token = extractToken(req);
  if (!token) return errorResponse("Missing Authentication", 401, req);

  let payload: JwtPayload;
  try {
    payload = await verifyJwt(token);
  } catch (error) {
    console.error("JWT verification failed:", error);
    return errorResponse("Invalid JWT token", 401, req);
  }

  const result = await resolveSession(payload);
  if (!result.context) {
    return errorResponse(result.error || "Unauthorized", result.status || 401, req);
  }

  return result.context;
}

export async function optionalAuthenticate(req: Request): Promise<AuthContext | null> {
  const token = extractToken(req);
  if (!token) return null;

  let payload: JwtPayload;
  try {
    payload = await verifyJwt(token);
  } catch {
    return null;
  }

  const result = await resolveSession(payload);
  return result.context || null;
}
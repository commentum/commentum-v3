import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { getSupabaseClient } from "../_shared/db.ts";
import { signJwt } from "../_shared/jwt.ts";
import { authenticate } from "../_shared/auth-middleware.ts";
import { checkRateLimit, getClientIp } from "../_shared/rate-limit.ts";
import { getEnabledProviders } from "../_shared/providers/index.ts";

const RATE_LIMIT_LOGIN = { maxRequests: 10, windowMs: 60_000 };
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  const { method } = req;
  const db = getSupabaseClient();

  // --- LOGIN (POST) ---
  if (method === "POST") {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`login:${ip}`, RATE_LIMIT_LOGIN);
    if (!rl.allowed) {
      return errorResponse("Too many login attempts. Try again later.", 429, req);
    }

    let body: { provider?: string; access_token?: string; client_id?: string };
    try {
      body = await req.json();
    } catch {
      return errorResponse("Invalid JSON body", 400, req);
    }

    const providerKey = body.provider?.trim().toLowerCase();
    const { access_token, client_id } = body;
    if (!providerKey || !access_token) {
      return errorResponse("provider and access_token are required", 400, req);
    }

    const providers = getEnabledProviders();
    const providerImpl = providers.get(providerKey);
    if (!providerImpl) {
      const supported = [...providers.keys()].join(", ");
      return errorResponse(`Unsupported provider: ${providerKey}. Use: ${supported}`, 400, req);
    }

    // Verify with external provider (consumer can pass its own public OAuth client_id)
    const providerUser = await providerImpl.verify(access_token, {
      clientId: typeof client_id === "string" ? client_id : undefined,
    });
    if (!providerUser) {
      return errorResponse("Invalid or expired provider access token", 401, req);
    }

    // Upsert user
    const { data: existingUser } = await db
      .from("users")
      .select("id, username, avatar_url, role, provider, is_banned, created_at")
      .eq("provider", providerKey)
      .eq("provider_user_id", providerUser.provider_user_id)
      .maybeSingle();

    let user;
    if (existingUser) {
      if (existingUser.is_banned) {
        return errorResponse("User is banned", 403, req);
      }

      const updateData: Record<string, string> = {};
      if (existingUser.username !== providerUser.username) {
        updateData.username = providerUser.username;
      }
      if (providerUser.avatar_url && existingUser.avatar_url !== providerUser.avatar_url) {
        updateData.avatar_url = providerUser.avatar_url;
      }

      if (Object.keys(updateData).length > 0) {
        const { data: updatedUser, error: updateErr } = await db
          .from("users")
          .update(updateData)
          .eq("id", existingUser.id)
          .select("id, username, avatar_url, role, provider, is_banned, created_at")
          .single();
        if (updateErr) {
          console.error("User profile update error:", updateErr);
          return errorResponse("Failed to update user profile", 500, req);
        }
        user = updatedUser;
      } else {
        user = existingUser;
      }
    } else {
      const { data: newUser, error } = await db
        .from("users")
        .insert({
          provider: providerKey,
          provider_user_id: providerUser.provider_user_id,
          username: providerUser.username,
          avatar_url: providerUser.avatar_url || null,
        })
        .select("id, username, avatar_url, role, provider, is_banned, created_at")
        .single();
      if (error || !newUser) {
        console.error("Create user error:", error);
        return errorResponse("Failed to create user", 500, req);
      }
      user = newUser;
    }

    // Create session (7 days)
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    const { data: session, error: sessionErr } = await db
      .from("sessions")
      .insert({ user_id: user.id, expires_at: expiresAt })
      .select("id, expires_at")
      .single();

    if (sessionErr || !session) {
      console.error("Create session error:", sessionErr);
      return errorResponse("Failed to create session", 500, req);
    }

    const token = await signJwt({
      sub: user.id,
      sid: session.id,
      provider: providerKey,
      role: user.role,
    });

    return jsonResponse(
      {
        token,
        expires_at: session.expires_at,
        user: {
          id: user.id,
          username: user.username,
          avatar_url: user.avatar_url,
          role: user.role,
          provider: providerKey,
          created_at: user.created_at,
        },
      },
      200,
      req,
    );
  }

  // --- LOGOUT (DELETE) ---
  if (method === "DELETE") {
    const auth = await authenticate(req);
    if (auth instanceof Response) return auth;

    const { error } = await db
      .from("sessions")
      .update({ revoked: true })
      .eq("id", auth.sessionId);

    if (error) {
      console.error("Revoke session error:", error);
      return errorResponse("Failed to revoke session", 500, req);
    }

    return jsonResponse({ message: "Logged out successfully" }, 200, req);
  }

  return errorResponse("Method not allowed", 405, req);
});

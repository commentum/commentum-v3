import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { getSupabaseClient } from "../_shared/db.ts";
import { authenticate } from "../_shared/auth-middleware.ts";
import { requireRole } from "../_shared/role-guard.ts";

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;

  const roleErr = await requireRole(auth, "moderator", "admin");
  if (roleErr) return roleErr;

  let body: { comment_id?: string; status?: string };
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body", 400, req);
  }

  const { comment_id, status } = body;
  if (!comment_id || typeof comment_id !== "string") {
    return errorResponse("comment_id is required", 400, req);
  }
  if (!status || !["active", "hidden", "removed"].includes(status)) {
    return errorResponse("status must be active, hidden, or removed", 400, req);
  }

  const db = getSupabaseClient();

  const { data: comment, error } = await db
    .from("posts")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", comment_id)
    .select("id, status, updated_at")
    .maybeSingle();

  if (error || !comment) {
    return errorResponse("Comment not found or update failed", 404, req);
  }

  return jsonResponse({ comment }, 200, req);
});

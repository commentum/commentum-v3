import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { getSupabaseClient } from "../_shared/db.ts";
import { authenticate } from "../_shared/auth-middleware.ts";
import { checkRateLimit } from "../_shared/rate-limit.ts";

const RATE_LIMIT = { maxRequests: 5, windowMs: 60_000 };
const AUTO_HIDE_THRESHOLD = 5;

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;

  const rl = checkRateLimit(`report:${auth.userId}`, RATE_LIMIT);
  if (!rl.allowed) {
    return errorResponse("Too many reports. Try again later.", 429, req);
  }

  let body: { post_id?: string; reason?: string };
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body", 400, req);
  }

  const { post_id, reason } = body;
  if (!post_id || typeof post_id !== "string") {
    return errorResponse("post_id is required", 400, req);
  }
  const trimmedReason = typeof reason === "string" ? reason.trim() : "";
  if (!trimmedReason) {
    return errorResponse("reason is required", 400, req);
  }
  if (trimmedReason.length > 500) {
    return errorResponse("reason must be 500 characters or less", 400, req);
  }

  const db = getSupabaseClient();

  // Verify post exists
  const { data: post, error: postErr } = await db
    .from("posts")
    .select("id, status")
    .eq("id", post_id)
    .maybeSingle();

  if (postErr || !post) {
    return errorResponse("Post not found", 404, req);
  }

  // Insert report (enforced unique per post_id + reporter_id in DB)
  const { error } = await db
    .from("reports")
    .insert({
      post_id,
      reporter_id: auth.userId,
      reason: trimmedReason,
      status: "pending",
    });

  if (error) {
    if (error.code === "23505") {
      return errorResponse("You have already reported this post", 400, req);
    }
    console.error("Report insert error:", error);
    return errorResponse("Failed to submit report", 500, req);
  }

  // Count only pending reports for auto-hide threshold
  const { count } = await db
    .from("reports")
    .select("id", { count: "exact", head: true })
    .eq("post_id", post_id)
    .eq("status", "pending");

  if (count && count >= AUTO_HIDE_THRESHOLD && post.status === "active") {
    await db
      .from("posts")
      .update({ status: "hidden", updated_at: new Date().toISOString() })
      .eq("id", post_id);
  }

  return jsonResponse({ message: "Report submitted" }, 201, req);
});

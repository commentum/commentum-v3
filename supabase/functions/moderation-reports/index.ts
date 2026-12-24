import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { getSupabaseClient } from "../_shared/db.ts";
import { authenticate } from "../_shared/auth-middleware.ts";
import { requireRole } from "../_shared/role-guard.ts";

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;

  const roleErr = await requireRole(auth, "moderator", "admin");
  if (roleErr) return roleErr;

  const db = getSupabaseClient();

  if (req.method === "GET") {
    const url = new URL(req.url);
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
    const offset = Math.max(Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);
    const statusFilter = url.searchParams.get("status") || "pending";

    if (!["pending", "resolved", "dismissed"].includes(statusFilter)) {
      return errorResponse("status must be pending, resolved, or dismissed", 400, req);
    }

    const { data: reports, error } = await db
      .from("reports")
      .select(`
        id, reason, created_at, resolved, status,
        post_id,
        posts!inner(
          id, content, status, user_id,
          user:users!inner(username, avatar_url),
          parent_id,
          parent:posts!parent_id(
            id, content,
            user:users(username)
          )
        ),
        reporter:users!reports_reporter_id_fkey(username)
      `)
      .eq("status", statusFilter)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      console.error("Fetch reports error:", error);
      return errorResponse("Failed to fetch reports", 500, req);
    }

    const result = (reports || []).map((r: any) => ({
      id: r.id,
      reason: r.reason,
      status: r.status,
      resolved: r.resolved,
      created_at: r.created_at,
      comment_id: r.post_id,
      comment_content: r.posts?.content ?? null,
      comment_status: r.posts?.status ?? null,
      comment_author: r.posts?.user?.username ?? null,
      comment_author_avatar: r.posts?.user?.avatar_url ?? null,
      parent_content: r.posts?.parent?.content ?? null,
      parent_author: r.posts?.parent?.user?.username ?? null,
      reporter: r.reporter?.username ?? null,
    }));

    return jsonResponse({ reports: result }, 200, req);
  }

  if (req.method === "PATCH") {
    let body: { report_id?: string; status?: string };
    try {
      body = await req.json();
    } catch {
      return errorResponse("Invalid JSON body", 400, req);
    }

    const { report_id, status } = body;
    if (!report_id || typeof report_id !== "string") {
      return errorResponse("report_id is required", 400, req);
    }
    if (!status || !["pending", "resolved", "dismissed"].includes(status)) {
      return errorResponse("status must be pending, resolved, or dismissed", 400, req);
    }

    const { data: report, error } = await db
      .from("reports")
      .update({
        status,
        resolved: status !== "pending",
      })
      .eq("id", report_id)
      .select("id, post_id, status, resolved")
      .maybeSingle();

    if (error) {
      console.error("Update report error:", error);
      return errorResponse("Failed to update report", 500, req);
    }
    if (!report) {
      return errorResponse("Report not found", 404, req);
    }

    return jsonResponse({ report }, 200, req);
  }

  return errorResponse("Method not allowed", 405, req);
});

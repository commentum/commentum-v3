import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { getSupabaseClient } from "../_shared/db.ts";
import { authenticate, optionalAuthenticate } from "../_shared/auth-middleware.ts";
import { checkRateLimit } from "../_shared/rate-limit.ts";
import {
  POST_SELECT,
  type PostCursor,
  type PostSort,
  decodeCursor,
  encodeCursor,
  getMaxContentLength,
  normalizePost,
  parseSort,
} from "../_shared/posts.ts";

const RATE_LIMIT_COMMENT = { maxRequests: 5, windowMs: 60_000 };
const RATE_LIMIT_REPLY = { maxRequests: 10, windowMs: 60_000 };
const RATE_LIMIT_UPDATE = { maxRequests: 10, windowMs: 60_000 };
const RATE_LIMIT_DELETE = { maxRequests: 10, windowMs: 60_000 };
const REPLY_PREVIEW_LIMIT = 5;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function applyEpisodeFilter(query: any, episodeParam: string | null) {
  if (episodeParam === null || episodeParam === undefined) return query;
  const normalized = episodeParam.trim().toLowerCase();
  if (normalized === "0" || normalized === "none" || normalized === "null") {
    return query.is("episode_number", null);
  }
  const epNum = Number.parseInt(normalized, 10);
  if (!Number.isNaN(epNum) && epNum > 0) {
    return query.eq("episode_number", epNum);
  }
  return query;
}

function applySortAndCursor(query: any, sort: PostSort, cursor: PostCursor | null) {
  if (sort === "new") {
    query = query.order("created_at", { ascending: false }).order("id", { ascending: false });
    if (cursor) {
      const ts = cursor.created_at;
      if (cursor.id && UUID_REGEX.test(cursor.id)) {
        query = query.or(`created_at.lt.${ts},and(created_at.eq.${ts},id.lt.${cursor.id})`);
      } else {
        query = query.lt("created_at", ts);
      }
    }
    return query;
  }

  if (sort === "old") {
    query = query.order("created_at", { ascending: true }).order("id", { ascending: true });
    if (cursor) {
      const ts = cursor.created_at;
      if (cursor.id && UUID_REGEX.test(cursor.id)) {
        query = query.or(`created_at.gt.${ts},and(created_at.eq.${ts},id.gt.${cursor.id})`);
      } else {
        query = query.gt("created_at", ts);
      }
    }
    return query;
  }

  // Default: "top"
  query = query
    .order("score", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (cursor) {
    const ts = cursor.created_at;
    if (typeof cursor.score === "number" && Number.isFinite(cursor.score)) {
      const score = Math.trunc(cursor.score);
      if (cursor.id && UUID_REGEX.test(cursor.id)) {
        query = query.or(
          `score.lt.${score},and(score.eq.${score},created_at.lt.${ts}),and(score.eq.${score},created_at.eq.${ts},id.lt.${cursor.id})`,
        );
      } else {
        query = query.or(`score.lt.${score},and(score.eq.${score},created_at.lt.${ts})`);
      }
    } else {
      // Legacy ISO timestamp cursor fallback
      query = query.lt("created_at", ts);
    }
  }

  return query;
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  const { method } = req;
  const db = getSupabaseClient();
  const maxLen = getMaxContentLength();

  // Authenticate based on method
  const auth = method === "GET"
    ? await optionalAuthenticate(req)
    : await authenticate(req);

  if (auth instanceof Response) return auth;

  try {
    // --- CREATE (POST) ---
    if (method === "POST") {
      if (!auth) return errorResponse("Unauthorized", 401, req);

      let body: {
        content?: string;
        media_id?: string;
        media_provider?: string;
        parent_id?: string;
        client?: string;
        episode_number?: number | null;
      };
      try {
        body = await req.json();
      } catch {
        return errorResponse("Invalid JSON body", 400, req);
      }

      const { content, media_id, media_provider, parent_id, client } = body;

      // Separate rate limit for root comments vs replies (matches API_REFERENCE.md)
      const isReply = Boolean(parent_id);
      const rl = checkRateLimit(
        isReply ? `reply-create:${auth.userId}` : `post-create:${auth.userId}`,
        isReply ? RATE_LIMIT_REPLY : RATE_LIMIT_COMMENT,
      );
      if (!rl.allowed) {
        return errorResponse("Too many posts. Try again later.", 429, req);
      }

      let episode_number: number | null = body.episode_number ?? null;
      if (
        episode_number !== null &&
        (typeof episode_number !== "number" || Number.isNaN(episode_number) || episode_number < 0)
      ) {
        return errorResponse("episode_number must be a valid non-negative integer", 400, req);
      }
      if (episode_number !== null) {
        episode_number = Math.floor(episode_number);
        // Normalize 0 to null so POST matches GET?episode_number=0 (series-level) semantics
        if (episode_number === 0) episode_number = null;
      }

      if (!content || typeof content !== "string") {
        return errorResponse("content is required and must be a string", 400, req);
      }
      const trimmed = content.trim();
      if (trimmed.length === 0) return errorResponse("content cannot be empty", 400, req);
      if (trimmed.length > maxLen) {
        return errorResponse(`content must be ${maxLen} characters or less`, 400, req);
      }

      if (!media_id && !parent_id) {
        return errorResponse("Either media_id (for comments) or parent_id (for replies) is required", 400, req);
      }

      let finalMediaId = media_id?.trim() || null;
      let finalMediaProvider = media_provider?.trim().toLowerCase() || null;
      let finalEpisodeNumber = episode_number;
      let finalRootId: string | null = null;

      if (parent_id) {
        const { data: parentPost, error: parentErr } = await db
          .from("posts")
          .select("id, root_id, media_id, media_provider, episode_number, status")
          .eq("id", parent_id)
          .maybeSingle();

        if (parentErr || !parentPost) return errorResponse("Parent post not found", 404, req);
        if (parentPost.status !== "active") {
          return errorResponse("Cannot reply to inactive post", 400, req);
        }

        finalRootId = parentPost.root_id || parentPost.id;
        finalMediaId = finalMediaId || parentPost.media_id || null;
        finalMediaProvider = finalMediaProvider || parentPost.media_provider || null;
        if (finalEpisodeNumber === null && parentPost.episode_number !== undefined) {
          finalEpisodeNumber = parentPost.episode_number ?? null;
        }
      }

      const clientHeader = req.headers.get("x-commentum-client")?.trim();
      const insertPayload: Record<string, any> = {
        user_id: auth.userId,
        content: trimmed,
        media_id: finalMediaId,
        media_provider: finalMediaProvider,
        episode_number: finalEpisodeNumber,
        parent_id: parent_id || null,
        client: client?.trim() || clientHeader || null,
        status: "active",
      };
      if (finalRootId) {
        insertPayload.root_id = finalRootId;
      }

      const { data: post, error } = await db
        .from("posts")
        .insert(insertPayload)
        .select(POST_SELECT)
        .single();

      if (error || !post) {
        console.error("Insert error:", error);
        return errorResponse("Failed to create post", 500, req);
      }

      return jsonResponse({ post: normalizePost(post) }, 201, req);
    }

    // --- UPDATE (PATCH) ---
    if (method === "PATCH") {
      if (!auth) return errorResponse("Unauthorized", 401, req);
      const rl = checkRateLimit(`post-update:${auth.userId}`, RATE_LIMIT_UPDATE);
      if (!rl.allowed) return errorResponse("Too many updates. Try again later.", 429, req);

      let body: { id?: string; content?: string };
      try {
        body = await req.json();
      } catch {
        return errorResponse("Invalid JSON body", 400, req);
      }

      const { id, content } = body;
      if (!id || typeof id !== "string") return errorResponse("id is required", 400, req);
      if (!content || typeof content !== "string") return errorResponse("content is required", 400, req);

      const trimmed = content.trim();
      if (trimmed.length === 0) return errorResponse("content cannot be empty", 400, req);
      if (trimmed.length > maxLen) {
        return errorResponse(`content must be ${maxLen} characters or less`, 400, req);
      }

      const { data: post, error: postErr } = await db
        .from("posts")
        .select("id, user_id, status")
        .eq("id", id)
        .maybeSingle();

      if (postErr || !post) return errorResponse("Post not found", 404, req);
      if (post.user_id !== auth.userId) return errorResponse("You can only edit your own posts", 403, req);
      if (post.status !== "active") return errorResponse("Cannot edit inactive post", 400, req);

      const { data: updated, error } = await db
        .from("posts")
        .update({ content: trimmed, updated_at: new Date().toISOString() })
        .eq("id", id)
        .select(POST_SELECT)
        .single();

      if (error || !updated) {
        console.error("Update error:", error);
        return errorResponse("Failed to update post", 500, req);
      }

      const { data: voteRow } = await db
        .from("votes")
        .select("post_id, vote_type")
        .eq("post_id", id)
        .eq("user_id", auth.userId)
        .maybeSingle();

      const voteMap = voteRow ? new Map([[voteRow.post_id, voteRow.vote_type]]) : undefined;
      return jsonResponse({ post: normalizePost(updated, voteMap) }, 200, req);
    }

    // --- DELETE (DELETE) ---
    if (method === "DELETE") {
      if (!auth) return errorResponse("Unauthorized", 401, req);
      const rl = checkRateLimit(`post-delete:${auth.userId}`, RATE_LIMIT_DELETE);
      if (!rl.allowed) return errorResponse("Too many deletions. Try again later.", 429, req);

      const url = new URL(req.url);
      let id = url.searchParams.get("id");

      if (!id) {
        try {
          const body = await req.json();
          id = body.id;
        } catch {
          // ignore
        }
      }

      if (!id || typeof id !== "string") {
        return errorResponse("id is required (query param or body)", 400, req);
      }

      const { data: post, error: postErr } = await db
        .from("posts")
        .select("id, user_id")
        .eq("id", id)
        .maybeSingle();

      if (postErr || !post) return errorResponse("Post not found", 404, req);
      if (post.user_id !== auth.userId) return errorResponse("You can only delete your own posts", 403, req);

      const { data: deleted, error } = await db
        .from("posts")
        .update({ status: "deleted", updated_at: new Date().toISOString() })
        .eq("id", id)
        .select("id, status, updated_at")
        .single();

      if (error || !deleted) {
        console.error("Delete error:", error);
        return errorResponse("Failed to delete post", 500, req);
      }

      return jsonResponse({ post: deleted }, 200, req);
    }

    // --- LIST / GET SINGLE (GET) ---
    if (method === "GET") {
      const url = new URL(req.url);
      const singleId = url.searchParams.get("id");

      // Single post lookup
      if (singleId) {
        const { data: post, error } = await db
          .from("posts")
          .select(POST_SELECT)
          .eq("id", singleId)
          .eq("status", "active")
          .maybeSingle();

        if (error) {
          console.error("Fetch single post error:", error);
          return errorResponse("Failed to fetch post", 500, req);
        }
        if (!post) return errorResponse("Post not found", 404, req);

        let voteMap: Map<string, number> | undefined;
        if (auth) {
          const { data: voteRow } = await db
            .from("votes")
            .select("post_id, vote_type")
            .eq("post_id", singleId)
            .eq("user_id", auth.userId)
            .maybeSingle();
          if (voteRow) {
            voteMap = new Map([[voteRow.post_id, voteRow.vote_type]]);
          }
        }

        return jsonResponse({ post: normalizePost(post, voteMap) }, 200, req);
      }

      const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
      const sort = parseSort(url.searchParams.get("sort"));
      const rawCursor = url.searchParams.get("cursor");
      const cursor = decodeCursor(rawCursor, sort);

      if (rawCursor && !cursor) {
        return errorResponse("Invalid cursor parameter", 400, req);
      }

      const media_id = url.searchParams.get("media_id")?.trim() || null;
      const media_provider = url.searchParams.get("media_provider")?.trim().toLowerCase() || null;
      const root_id = url.searchParams.get("root_id")?.trim() || null;
      const parent_id = url.searchParams.get("parent_id")?.trim() || null;
      const episode_param = url.searchParams.get("episode_number");

      if (!media_id && !root_id && !parent_id) {
        return errorResponse("id, media_id (for comments), or root_id/parent_id (for replies) is required", 400, req);
      }

      let query = db
        .from("posts")
        .select(POST_SELECT)
        .eq("status", "active")
        .limit(limit);

      if (media_id) {
        query = query.eq("media_id", media_id).is("parent_id", null);
        if (media_provider) {
          query = query.eq("media_provider", media_provider);
        }
        query = applyEpisodeFilter(query, episode_param);
      } else if (parent_id) {
        query = query.eq("parent_id", parent_id);
      } else if (root_id) {
        query = query.eq("root_id", root_id).neq("id", root_id);
      }

      query = applySortAndCursor(query, sort, cursor);

      const { data: posts, error } = await query;
      if (error) {
        console.error("Fetch posts error:", error);
        return errorResponse("Failed to fetch posts", 500, req);
      }

      const fetchedPosts = (posts || []) as Record<string, any>[];
      let result: Record<string, any>[] = [];
      let totalCommentCount = 0;
      let totalReplyCount = 0;

      if (media_id) {
        let commentCountQuery = db
          .from("posts")
          .select("id", { count: "exact", head: true })
          .eq("media_id", media_id)
          .is("parent_id", null)
          .eq("status", "active");

        if (media_provider) {
          commentCountQuery = commentCountQuery.eq("media_provider", media_provider);
        }
        commentCountQuery = applyEpisodeFilter(commentCountQuery, episode_param);

        const rootIds = fetchedPosts.map((p) => p.id as string);

        // Run total comment count and batched reply preview fetch in parallel (eliminates N+1)
        const [{ count: commentCount }, repliesResult] = await Promise.all([
          commentCountQuery,
          rootIds.length > 0
            ? db
                .from("posts")
                .select(POST_SELECT)
                .in("root_id", rootIds)
                .not("parent_id", "is", null)
                .eq("status", "active")
                .order("score", { ascending: false })
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
            : Promise.resolve({ data: [] as Record<string, any>[], error: null }),
        ]);

        totalCommentCount = commentCount || 0;

        const repliesByRoot = new Map<string, Record<string, any>[]>();
        for (const reply of (repliesResult.data || []) as Record<string, any>[]) {
          const rid = reply.root_id as string;
          const bucket = repliesByRoot.get(rid);
          if (bucket) {
            bucket.push(reply);
          } else {
            repliesByRoot.set(rid, [reply]);
          }
        }

        result = fetchedPosts.map((p) => {
          const allReplies = repliesByRoot.get(p.id) || [];
          return {
            ...p,
            replies: allReplies.slice(0, REPLY_PREVIEW_LIMIT),
            has_more_replies: allReplies.length > REPLY_PREVIEW_LIMIT,
            replies_count: allReplies.length,
          };
        });
      } else {
        let replyCountQuery = db
          .from("posts")
          .select("id", { count: "exact", head: true })
          .eq("status", "active");

        if (parent_id) {
          replyCountQuery = replyCountQuery.eq("parent_id", parent_id);
        } else if (root_id) {
          replyCountQuery = replyCountQuery.eq("root_id", root_id).neq("id", root_id);
        }

        const { count: replyCount } = await replyCountQuery;
        totalReplyCount = replyCount || 0;
        result = fetchedPosts;
      }

      // Attach consistent user_vote field (always null when unauthenticated or no vote)
      const voteMap = new Map<string, number>();
      if (auth && result.length > 0) {
        const allIds = media_id
          ? result.flatMap((p) => [p.id, ...(p.replies || []).map((r: any) => r.id)])
          : result.map((p) => p.id);

        if (allIds.length > 0) {
          const { data: userVotes } = await db
            .from("votes")
            .select("post_id, vote_type")
            .in("post_id", allIds)
            .eq("user_id", auth.userId);

          for (const v of userVotes || []) {
            voteMap.set(v.post_id, v.vote_type);
          }
        }
      }

      const normalizedResult = result.map((p) => {
        const item = normalizePost(p, voteMap);
        if (Array.isArray(p.replies)) {
          item.replies = p.replies.map((r: Record<string, any>) => normalizePost(r, voteMap));
        }
        return item;
      });

      const lastItem = normalizedResult.length === limit ? normalizedResult[normalizedResult.length - 1] : null;
      const nextCursor = lastItem
        ? encodeCursor({
            sort,
            score: sort === "top" ? lastItem.score : undefined,
            created_at: lastItem.created_at,
            id: lastItem.id,
          })
        : null;

      if (media_id) {
        return jsonResponse(
          {
            comments: normalizedResult,
            comment_count: totalCommentCount,
            next_cursor: nextCursor,
          },
          200,
          req,
        );
      }

      return jsonResponse(
        {
          replies: normalizedResult,
          reply_count: totalReplyCount,
          next_cursor: nextCursor,
        },
        200,
        req,
      );
    }

    return errorResponse("Method not allowed", 405, req);
  } catch (err) {
    console.error("Unexpected error:", err);
    return errorResponse("Internal Server Error", 500, req);
  }
});

export const POST_SELECT =
  "id, client, content, score, status, created_at, updated_at, user_id, parent_id, root_id, media_id, media_provider, episode_number, user:users!inner(username, avatar_url)";

export type PostSort = "top" | "new" | "old";

export interface PostCursor {
  sort: PostSort;
  score?: number;
  created_at: string;
  id?: string;
}

export function parseSort(value: string | null): PostSort {
  if (value === "new" || value === "old" || value === "top") return value;
  return "top";
}

export function encodeCursor(cursor: PostCursor): string {
  return btoa(JSON.stringify(cursor))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeCursor(raw: string | null, fallbackSort: PostSort): PostCursor | null {
  if (!raw) return null;

  // Try structured base64url keyset cursor first
  try {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded));
    if (parsed && typeof parsed.created_at === "string") {
      return {
        sort: parseSort(parsed.sort || fallbackSort),
        score: typeof parsed.score === "number" ? parsed.score : undefined,
        created_at: parsed.created_at,
        id: typeof parsed.id === "string" ? parsed.id : undefined,
      };
    }
  } catch {
    // Fall through to legacy ISO timestamp cursor support
  }

  // Backward compatibility for legacy ISO timestamp cursors
  if (!Number.isNaN(Date.parse(raw))) {
    return {
      sort: fallbackSort,
      created_at: raw,
    };
  }

  return null;
}

export function normalizePost(
  post: Record<string, any>,
  voteMap?: Map<string, number>,
): Record<string, any> {
  return {
    ...post,
    user_vote: voteMap ? (voteMap.get(post.id) ?? null) : null,
  };
}

export function getMaxContentLength(): number {
  const configured = Number.parseInt(Deno.env.get("MAX_COMMENT_LENGTH") || "500", 10);
  if (!Number.isFinite(configured) || configured < 1) return 500;
  return Math.min(configured, 500);
}

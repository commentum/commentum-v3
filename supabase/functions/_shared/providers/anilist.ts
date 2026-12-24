import { type AuthProvider, type ProviderUser, PROVIDER_FETCH_TIMEOUT_MS } from "./types.ts";

export const anilistProvider: AuthProvider = {
  id: "anilist",
  async verify(accessToken: string): Promise<ProviderUser | null> {
    try {
      const res = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          query: "query { Viewer { id name avatar { large } } }",
        }),
        signal: AbortSignal.timeout(PROVIDER_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.text();
        return null;
      }
      const data = await res.json();
      const viewer = data?.data?.Viewer;
      if (!viewer?.id || !viewer?.name) return null;
      return {
        provider_user_id: String(viewer.id),
        username: String(viewer.name),
        avatar_url: viewer.avatar?.large || undefined,
      };
    } catch {
      return null;
    }
  },
};

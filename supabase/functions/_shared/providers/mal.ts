import { type AuthProvider, type ProviderUser, PROVIDER_FETCH_TIMEOUT_MS } from "./types.ts";

export const malProvider: AuthProvider = {
  id: "mal",
  async verify(accessToken: string): Promise<ProviderUser | null> {
    try {
      const res = await fetch("https://api.myanimelist.net/v2/users/@me?fields=picture", {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(PROVIDER_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.text();
        return null;
      }
      const data = await res.json();
      if (!data?.id || !data?.name) return null;
      return {
        provider_user_id: String(data.id),
        username: String(data.name),
        avatar_url: data.picture || undefined,
      };
    } catch {
      return null;
    }
  },
};

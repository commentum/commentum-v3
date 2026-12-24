import { type AuthProvider, type ProviderUser, PROVIDER_FETCH_TIMEOUT_MS } from "./types.ts";

export const simklProvider: AuthProvider = {
  id: "simkl",
  async verify(accessToken: string): Promise<ProviderUser | null> {
    const clientId = Deno.env.get("SIMKL_CLIENT_ID");
    if (!clientId) {
      console.error("SIMKL_CLIENT_ID is not configured");
      return null;
    }
    try {
      const res = await fetch("https://api.simkl.com/users/settings", {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "simkl-api-key": clientId,
        },
        signal: AbortSignal.timeout(PROVIDER_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.text();
        return null;
      }
      const data = await res.json();
      const account = data?.account;
      if (!account?.id) return null;
      return {
        provider_user_id: String(account.id),
        username: data.user?.name || `simkl_${account.id}`,
        avatar_url: data.account?.avatar || undefined,
      };
    } catch {
      return null;
    }
  },
};

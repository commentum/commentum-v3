import {
  type AuthProvider,
  type ProviderUser,
  type ProviderVerifyOptions,
  PROVIDER_FETCH_TIMEOUT_MS,
} from "./types.ts";

export const simklProvider: AuthProvider = {
  id: "simkl",
  async verify(accessToken: string, options?: ProviderVerifyOptions): Promise<ProviderUser | null> {
    const clientId = options?.clientId?.trim() || Deno.env.get("SIMKL_CLIENT_ID")?.trim();
    if (!clientId) {
      console.error("Simkl client_id not provided by consumer and SIMKL_CLIENT_ID is not configured");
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

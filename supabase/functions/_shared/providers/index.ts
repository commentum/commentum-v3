import { type AuthProvider } from "./types.ts";
import { malProvider } from "./mal.ts";
import { anilistProvider } from "./anilist.ts";
import { simklProvider } from "./simkl.ts";

const ALL_PROVIDERS: AuthProvider[] = [
  malProvider,
  anilistProvider,
  simklProvider,
];

export function getEnabledProviders(): Map<string, AuthProvider> {
  const configured = Deno.env.get("ENABLED_PROVIDERS")
    ?.split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const map = new Map<string, AuthProvider>();
  for (const provider of ALL_PROVIDERS) {
    if (!configured || configured.length === 0 || configured.includes(provider.id)) {
      map.set(provider.id, provider);
    }
  }
  return map;
}

export type { AuthProvider, ProviderUser } from "./types.ts";

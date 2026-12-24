export interface ProviderUser {
  provider_user_id: string;
  username: string;
  avatar_url?: string;
}

export interface AuthProvider {
  readonly id: string;
  verify(accessToken: string): Promise<ProviderUser | null>;
}

export const PROVIDER_FETCH_TIMEOUT_MS = 8_000;

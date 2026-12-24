export interface ProviderUser {
  provider_user_id: string;
  username: string;
  avatar_url?: string;
}

export interface ProviderVerifyOptions {
  /** Optional public OAuth client ID supplied by the consumer app (e.g., Simkl). */
  clientId?: string;
}

export interface AuthProvider {
  readonly id: string;
  verify(accessToken: string, options?: ProviderVerifyOptions): Promise<ProviderUser | null>;
}

export const PROVIDER_FETCH_TIMEOUT_MS = 8_000;

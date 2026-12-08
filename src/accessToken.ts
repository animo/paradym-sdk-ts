import { createClient, urlSearchParamsBodySerializer } from '../generated/wallets/client'

/** The token endpoint's response (RFC 6749 §5.1). The access token is opaque, so don't parse it. */
export interface AccessTokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
}

export interface OAuthClientCredentials {
  clientId: string
  clientSecret: string
  baseUrl?: string
}

// Leaves time for a request that carries the token to reach the API before the token expires.
const REFRESH_BEFORE_EXPIRY_SECONDS = 60

/**
 * Requests an access token for the Paradym API with the `client_credentials` grant of an OAuth client.
 * Throws the error response of the token endpoint, as the API methods do.
 */
export async function requestAccessToken({
  clientId,
  clientSecret,
  baseUrl = 'https://api.paradym.id',
}: OAuthClientCredentials): Promise<AccessTokenResponse> {
  const { data } = await createClient({ baseUrl, throwOnError: true }).post<
    { 200: AccessTokenResponse },
    unknown,
    true
  >({
    url: '/oauth/token',
    // client_secret_basic, which form-encodes the id and secret first (RFC 6749 §2.3.1)
    security: [{ type: 'http', scheme: 'basic' }],
    auth: `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
    body: { grant_type: 'client_credentials' },
    ...urlSearchParamsBodySerializer,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })

  return data
}

/**
 * Keeps the access token of an OAuth client and requests a new one shortly before it expires.
 * Calls made while a token is being requested share that request.
 */
export function createAccessTokenCache(credentials: OAuthClientCredentials) {
  let accessToken: Promise<string> | undefined
  let refreshAt = 0

  return {
    get() {
      if (!accessToken || Date.now() >= refreshAt) {
        refreshAt = Number.POSITIVE_INFINITY
        accessToken = requestAccessToken(credentials).then(
          (response) => {
            refreshAt = Date.now() + (response.expires_in - REFRESH_BEFORE_EXPIRY_SECONDS) * 1000
            return response.access_token
          },
          (error) => {
            accessToken = undefined
            throw error
          }
        )
      }

      return accessToken
    },

    clear() {
      accessToken = undefined
    },
  }
}

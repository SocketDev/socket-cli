import { createHash } from 'node:crypto'

import { AuthError } from './errors.mts'
import constants from '../constants.mts'

const retiredTokenMessage =
  'This API token no longer works. Run `socket login` or replace SOCKET_CLI_API_TOKEN.'

// Only show the known message. Other errors can contain a vault path or token.
export function tokenFailureMessage(
  cause: string | undefined,
  fallback: string,
): string {
  return cause === retiredTokenMessage ? retiredTokenMessage : fallback
}

// Direct requests and helpers bypass the SDK. Match validateSdkApiToken
// in socket-sdk-js/src/auth.mts before handing them a credential.
export function validateApiToken(token: string): string
export function validateApiToken(token: string | undefined): string | undefined
export function validateApiToken(
  token: string | undefined,
): string | undefined {
  // An empty string explicitly selects the public, token-free client.
  if (!token) {
    return token
  }
  const trimmed = token.trim()
  if (!trimmed) {
    throw new AuthError(
      'The API token is blank. Run `socket login` to set a token.',
    )
  }
  if (
    createHash('sha256').update(trimmed).digest('hex') ===
    constants.SOCKET_RETIRED_API_TOKEN_SHA256
  ) {
    throw new AuthError(retiredTokenMessage)
  }
  return trimmed
}

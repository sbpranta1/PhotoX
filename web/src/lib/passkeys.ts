import {
  browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, startRegistration, WebAuthnAbortService,
} from '@simplewebauthn/browser'
import { api, ok, type User } from '../api/client'

export { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, WebAuthnAbortService }

/** The user closed the system dialog: not something to show as an error. */
export const isCancelled = (e: unknown) => e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError')

/**
 * Signs in with a passkey. The device unlock (PIN, fingerprint, Face ID) is part of the ceremony,
 * so the server treats it as both factors and no authenticator code follows.
 *
 * With `conditional` the browser offers the passkey from the email field's autofill menu instead of
 * opening a modal, and the promise only settles once the user picks one.
 *
 * No email is sent: the server answers every caller the same way, so the request cannot be used to
 * ask whether an account exists, and the passkey is discoverable anyway.
 */
export async function signInWithPasskey(opts: { deviceName?: string; conditional?: boolean } = {}): Promise<User> {
  const optionsJSON = await ok(api.POST('/api/passkeys/login/options', { body: {} }))
  const response = await startAuthentication({ optionsJSON: optionsJSON as never, useBrowserAutofill: opts.conditional })
  const r = await ok(api.POST('/api/passkeys/login/verify', { body: { response, deviceName: opts.deviceName } }))
  return r.user
}

export type ReauthProof = { password?: string; code?: string; ticket?: string }

/** Adds a passkey to the signed-in account. [proof] re-authenticates, as the server requires. */
export async function addPasskey(proof: ReauthProof, deviceName?: string) {
  const optionsJSON = await ok(api.POST('/api/passkeys/register/options', { body: proof }))
  const response = await startRegistration({ optionsJSON: optionsJSON as never })
  return ok(api.POST('/api/passkeys/register/verify', { body: { response, deviceName } }))
}

/** Proves identity with a passkey the account already has, for the re-authentication above. */
export async function passkeyReauthTicket(): Promise<string> {
  const optionsJSON = await ok(api.POST('/api/passkeys/reauth/options'))
  const response = await startAuthentication({ optionsJSON: optionsJSON as never })
  const r = await ok(api.POST('/api/passkeys/reauth/verify', { body: { response } }))
  return r.ticket
}

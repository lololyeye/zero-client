/**
 * Passkey prompt at sign-in (Settings > General > "Passkey only when I click", on by default).
 *
 * Discord's sign-in page asks the browser for a passkey as soon as it loads, in "conditional" mode: a browser shows
 * that quietly in the autofill list. Electron cannot, so Windows Hello or a "insert your security key" window pops
 * up by itself. This wrapper turns down only those automatic requests, exactly as if the user had pressed Cancel
 * (NotAllowedError), and Discord carries on with the password form. A request made right after a click (the
 * passkey button, a security key prompt in two-factor) goes through unchanged. Nothing is read, stored or sent:
 * it never sees a credential, only whether the request came from a click.
 *
 * Runs in Discord's page world and must stay self-contained (it is serialized by executeInMainWorld).
 */
export function passkeyOnClick(): void {
  const C = (globalThis as any).CredentialsContainer;
  const original = C?.prototype?.get;
  if (typeof original !== 'function') return;
  Object.defineProperty(C.prototype, 'get', {
    configurable: true, writable: true,
    value: function get(this: unknown, options?: any) {
      const webauthn = !!options && typeof options === 'object' && 'publicKey' in options;
      const clicked = !!(globalThis as any).navigator?.userActivation?.isActive;
      if (webauthn && (options.mediation === 'conditional' || !clicked)) {
        return Promise.reject(new DOMException('The passkey prompt waits for a click (ZERO setting).', 'NotAllowedError'));
      }
      return original.call(this, options);
    },
  });
}

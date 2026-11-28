import { afterEach, describe, expect, it } from 'vitest';
import { passkeyOnClick } from '../src/preload/passkey';

const g = globalThis as any;
const saved = { C: g.CredentialsContainer, nav: Object.getOwnPropertyDescriptor(g, 'navigator') };
afterEach(() => {
  g.CredentialsContainer = saved.C;
  if (saved.nav) Object.defineProperty(g, 'navigator', saved.nav);
});

function setup(clicked: boolean) {
  const calls: unknown[] = [];
  class FakeContainer { get(o: unknown) { calls.push(o); return Promise.resolve('credential'); } }
  g.CredentialsContainer = FakeContainer;
  Object.defineProperty(g, 'navigator', { configurable: true, value: { userActivation: { isActive: clicked } } });
  passkeyOnClick();
  return { container: new FakeContainer(), calls };
}

describe('passkey prompt at sign-in', () => {
  it('turns down the automatic passkey request like a Cancel', async () => {
    const { container, calls } = setup(false);
    await expect(container.get({ publicKey: {}, mediation: 'conditional' })).rejects.toMatchObject({ name: 'NotAllowedError' });
    await expect(container.get({ publicKey: {} })).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(calls).toEqual([]);
  });
  it('lets a clicked passkey or security key request through', async () => {
    const { container, calls } = setup(true);
    await expect(container.get({ publicKey: { challenge: 1 } })).resolves.toBe('credential');
    expect(calls).toHaveLength(1);
    // conditional (autofill) mode is never shown by Electron, even after a click
    await expect(container.get({ publicKey: {}, mediation: 'conditional' })).rejects.toMatchObject({ name: 'NotAllowedError' });
  });
  it('leaves other credential types alone', async () => {
    const { container, calls } = setup(false);
    await expect(container.get({ password: true })).resolves.toBe('credential');
    expect(calls).toHaveLength(1);
  });
});

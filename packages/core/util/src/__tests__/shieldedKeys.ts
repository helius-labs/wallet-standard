import { SHIELDED_VIEW_GRANT_MAX_SECONDS } from '@solana/wallet-standard-features';
import { runInNewContext } from 'node:vm';
import { buildKeyDerivationMessage, ShieldedViewGrantStore } from '../shieldedKeys.js';

const origin = 'https://app.example';
const account = 'Account11111111111111111111111111111111111111';
const now = 1_700_000_000_000;

describe('ShieldedViewGrantStore', () => {
    let store: ShieldedViewGrantStore;

    beforeEach(() => {
        store = new ShieldedViewGrantStore();
    });

    it('clamps a longer request to 30 minutes', () => {
        const grant = store.grant({ origin, account, durationSeconds: 60 * 60, now });
        expect(grant.expiresAt).toBe(now + SHIELDED_VIEW_GRANT_MAX_SECONDS * 1000);
    });

    it('returns a live grant unchanged', () => {
        const first = store.grant({ origin, account, durationSeconds: 60, now });
        const again = store.grant({ origin, account, durationSeconds: 30 * 60, now: now + 1_000 });
        expect(again).toBe(first);
        expect(again.expiresAt).toBe(now + 60 * 1000);
    });

    it('treats a different origin as a different grant', () => {
        store.grant({ origin, account, durationSeconds: 60, now });
        expect(store.get({ origin: 'https://other.example', account, now })).toBeNull();
    });

    it('drops the grant at expiresAt', () => {
        const grant = store.grant({ origin, account, durationSeconds: 60, now });
        expect(store.get({ origin, account, now: grant.expiresAt - 1 })).toBe(grant);
        expect(store.get({ origin, account, now: grant.expiresAt })).toBeNull();
    });

    it('revokes a single grant or every origin for an account', () => {
        const other = 'Other111111111111111111111111111111111111111';
        store.grant({ origin, account, durationSeconds: 60, now });
        store.grant({ origin: 'https://other.example', account, durationSeconds: 60, now });
        store.grant({ origin, account: other, durationSeconds: 60, now });

        store.revoke({ origin, account });
        expect(store.get({ origin, account, now })).toBeNull();
        expect(store.get({ origin: 'https://other.example', account, now })).not.toBeNull();

        store.revokeAccount(account);
        expect(store.get({ origin: 'https://other.example', account, now })).toBeNull();
        expect(store.get({ origin, account: other, now })).not.toBeNull();
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects duration %s', (durationSeconds) => {
        expect(() => store.grant({ origin, account, durationSeconds, now })).toThrow(RangeError);
    });

    it('rejects an empty origin', () => {
        expect(() => store.grant({ origin: '', account, durationSeconds: 60, now })).toThrow(RangeError);
    });

    it('isolates grants by derivationMessageVersion and defaults to v1', () => {
        const g1 = store.grant({ origin, account, durationSeconds: 60, now });
        expect(g1.derivationMessageVersion).toBe('v1');
        expect(store.get({ origin, account, derivationMessageVersion: 'v1', now })).toBe(g1);
        expect(store.get({ origin, account, derivationMessageVersion: 'v0', now })).toBeNull();

        const g0 = store.grant({
            origin,
            account,
            derivationMessageVersion: 'v0',
            durationSeconds: 120,
            now,
        });
        expect(g0.derivationMessageVersion).toBe('v0');
        expect(store.get({ origin, account, derivationMessageVersion: 'v0', now })).toBe(g0);
        expect(store.get({ origin, account, derivationMessageVersion: 'v1', now })).toBe(g1);

        store.revokeAccount(account);
        expect(store.get({ origin, account, derivationMessageVersion: 'v0', now })).toBeNull();
        expect(store.get({ origin, account, derivationMessageVersion: 'v1', now })).toBeNull();
    });

    it('rejects an invalid derivationMessageVersion', () => {
        expect(() =>
            store.grant({
                origin,
                account,
                derivationMessageVersion: 'v2' as 'v1',
                durationSeconds: 60,
                now,
            })
        ).toThrow(RangeError);
    });
});

describe('buildKeyDerivationMessage', () => {
    const GOLDEN_V0_HEX_07 =
        'ff736f6c616e61206f6666636861696e' +
        '00' +
        '1d32a88533af12d35e5ac6fce817a4cb810bcc4115386b14a78e8b2ef09d864c' +
        '00' +
        '01' +
        '07'.repeat(32) +
        '0e00' +
        '545350502f6465726976652f7631';

    const GOLDEN_V1_HEX_07 =
        'ff736f6c616e61206f6666636861696e' + '01' + '01' + '07'.repeat(32) + '545350502f6465726976652f7631';

    it('builds the 64-byte v1 (default) and 99-byte v0 (legacy) golden vectors', () => {
        const signer = new Uint8Array(32).fill(0x07);
        const v1Default = buildKeyDerivationMessage(signer);
        const v1 = buildKeyDerivationMessage(signer, 'v1');
        const v0 = buildKeyDerivationMessage(signer, 'v0');

        expect(v1Default.length).toBe(64);
        expect(Buffer.from(v1Default).toString('hex')).toBe(GOLDEN_V1_HEX_07);
        expect(v1).toEqual(v1Default);
        expect(v0.length).toBe(99);
        expect(Buffer.from(v0).toString('hex')).toBe(GOLDEN_V0_HEX_07);
    });

    it('accepts a cross-realm Uint8Array', () => {
        const foreign = runInNewContext('new Uint8Array(32).fill(7)') as Uint8Array;
        expect(foreign instanceof Uint8Array).toBe(false);
        expect(Buffer.from(buildKeyDerivationMessage(foreign)).toString('hex')).toBe(GOLDEN_V1_HEX_07);
    });

    it('rejects invalid signer length or derivation message version', () => {
        expect(() => buildKeyDerivationMessage(new Uint8Array(31))).toThrow(RangeError);
        expect(() => buildKeyDerivationMessage(new Uint8Array(32), 'v2' as 'v1')).toThrow(RangeError);
    });
});

import { getAddressDecoder } from '@solana/addresses';
import {
    PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH,
    PrivacyRingsKey,
    type PrivacyRingsKeyDerivationVersion,
    type DecryptRequest,
    type PrivacyRingsKeyFeature,
} from '@solana/wallet-standard-features';
import type { WalletAccount } from '@wallet-standard/base';
import { runInNewContext } from 'node:vm';
import {
    buildKeyDerivationMessage,
    getPrivacyRingsKeysClient,
    getPrivacyRingsKeysSupportedVersions,
    PrivacyRingsKeysError,
    type PrivacyRingsKeysWallet,
} from '../privacyRingsKeys.js';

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

    it('rejects invalid signer length or version', () => {
        expect(() => buildKeyDerivationMessage(new Uint8Array(31))).toThrow(RangeError);
        expect(() => buildKeyDerivationMessage(new Uint8Array(32), 'v2' as 'v1')).toThrow(RangeError);
    });
});

describe('getPrivacyRingsKeysClient', () => {
    const addressDecoder = getAddressDecoder();
    const signerA = new Uint8Array(32).fill(0x11);
    const signerB = new Uint8Array(32).fill(0x22);
    const addressA = addressDecoder.decode(signerA);
    const addressB = addressDecoder.decode(signerB);

    function taggedKey(fill: number): Uint8Array {
        const key = new Uint8Array(33).fill(fill);
        key[0] = 0x04;
        return key;
    }

    function privacyRingsAddress(signer = signerA, scheme = 0x01): Uint8Array {
        const out = new Uint8Array(99).fill(1);
        out[0] = scheme;
        out.set(signer, 1);
        out[33] = 0x00;
        out.set(taggedKey(2), 66);
        return out;
    }

    function decryptRequest(): DecryptRequest {
        return {
            ciphertext: new Uint8Array(13).fill(5),
            viewingPublicKey: taggedKey(2),
            txViewingPublicKey: taggedKey(4),
            salt: new Uint8Array(16),
            slotIndex: 0,
        };
    }

    function makeFixture(supportedVersions: readonly PrivacyRingsKeyDerivationVersion[] = ['v1', 'v0']) {
        const account: WalletAccount = {
            address: addressA,
            publicKey: signerA,
            chains: ['solana:devnet'],
            features: [PrivacyRingsKey],
        };
        const getPublicKeys = jest.fn(async ({ version }: { version?: PrivacyRingsKeyDerivationVersion }) => ({
            privacyRingsAddress: privacyRingsAddress(signerA),
            version: version ?? ('v1' as const),
        }));
        const decryptUtxos = jest.fn(async ({ requests }: { requests: readonly DecryptRequest[] }) => ({
            plaintexts: requests.map((r) => new Uint8Array(r.ciphertext.length).fill(6)),
            nullifierSecret: new Uint8Array(PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH).fill(7),
        }));
        const grantView = jest.fn(async () => ({ expiresAt: 1_700_000_060_000 }));
        const feature: PrivacyRingsKeyFeature[typeof PrivacyRingsKey] = {
            version: '1.0.0',
            supportedVersions,
            getPublicKeys,
            decryptUtxos,
            grantView,
        };
        const wallet: PrivacyRingsKeysWallet = {
            accounts: [account],
            features: { [PrivacyRingsKey]: feature },
        };
        return { wallet, account, feature, getPublicKeys, decryptUtxos, grantView };
    }

    it('detects supported versions directly from a Wallet Standard wallet without wallet-adapter', () => {
        const { wallet, account } = makeFixture(['v1', 'v0']);
        expect(getPrivacyRingsKeysSupportedVersions(wallet)).toEqual(['v1', 'v0']);
        expect(getPrivacyRingsKeysSupportedVersions(wallet, account)).toEqual(['v1', 'v0']);

        const unsupportedAccount: WalletAccount = { ...account, features: [] };
        expect(getPrivacyRingsKeysSupportedVersions(wallet, unsupportedAccount)).toBeUndefined();
        expect(getPrivacyRingsKeysClient(wallet, unsupportedAccount)).toBeUndefined();
    });

    it('executes getPublicKeys, grantView, and decryptUtxos with owned copies', async () => {
        const { wallet, account } = makeFixture(['v1', 'v0']);
        const client = getPrivacyRingsKeysClient(wallet, account);
        expect(client?.supportedVersions).toEqual(['v1', 'v0']);

        const keys = await client!.getPublicKeys();
        expect(keys.version).toBe('v1');
        expect(keys.privacyRingsAddress.length).toBe(99);

        await expect(client!.grantView({ durationSeconds: 60 })).resolves.toEqual({ expiresAt: 1_700_000_060_000 });

        const decrypted = await client!.decryptUtxos({ requests: [decryptRequest()] });
        expect(decrypted.plaintexts).toEqual([new Uint8Array(13).fill(6)]);
        expect(decrypted.nullifierSecret).toEqual(new Uint8Array(PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH).fill(7));
    });

    it('throws typed PrivacyRingsKeysError codes for unsupported version, wrong address, and dropped wallet errors', async () => {
        const { wallet, account, getPublicKeys } = makeFixture(['v1']);
        const client = getPrivacyRingsKeysClient(wallet, account)!;

        await expect(client.getPublicKeys({ version: 'v0' })).rejects.toMatchObject({
            name: 'PrivacyRingsKeysError',
            code: 'UNSUPPORTED_VERSION',
        });
        expect(getPublicKeys).not.toHaveBeenCalled();

        getPublicKeys.mockResolvedValueOnce({ privacyRingsAddress: privacyRingsAddress(signerB), version: 'v1' });
        await expect(client.getPublicKeys()).rejects.toMatchObject({
            name: 'PrivacyRingsKeysError',
            code: 'INVALID_OUTPUT',
        });

        getPublicKeys.mockRejectedValueOnce(new Error('private viewing key leak'));
        const err = await client.getPublicKeys().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PrivacyRingsKeysError);
        expect((err as PrivacyRingsKeysError).code).toBe('WALLET_FAILED');
        expect((err as PrivacyRingsKeysError).message).not.toContain('private');
    });

    it('checks wallet.accounts by default and fails with NOT_CONNECTED or ACCOUNT_CHANGED', async () => {
        const { wallet, account, getPublicKeys } = makeFixture(['v1']);
        const client = getPrivacyRingsKeysClient(wallet, account)!;

        Object.assign(wallet, { accounts: [{ ...account, address: addressB, publicKey: signerB }] });
        await expect(client.getPublicKeys()).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
        expect(getPublicKeys).not.toHaveBeenCalled();

        Object.assign(wallet, { accounts: [] });
        await expect(client.getPublicKeys()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
        expect(getPublicKeys).not.toHaveBeenCalled();
    });

    it('discards results if the account disappears from wallet.accounts mid-call', async () => {
        const { wallet, account, getPublicKeys } = makeFixture(['v1']);
        const client = getPrivacyRingsKeysClient(wallet, account)!;

        getPublicKeys.mockImplementationOnce(async () => {
            Object.assign(wallet, { accounts: [{ ...account, address: addressB, publicKey: signerB }] });
            return { privacyRingsAddress: privacyRingsAddress(signerA), version: 'v1' };
        });
        await expect(client.getPublicKeys()).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
    });

    it('uses getCurrentAccount instead of wallet.accounts when provided', async () => {
        const { wallet, account, getPublicKeys } = makeFixture(['v1']);
        let current: WalletAccount | null = account;
        const client = getPrivacyRingsKeysClient(wallet, account, { getCurrentAccount: () => current })!;

        await expect(client.getPublicKeys()).resolves.toMatchObject({ version: 'v1' });

        // Still authorized in `wallet.accounts`, but no longer the selected account.
        current = { ...account, address: addressB, publicKey: signerB };
        await expect(client.getPublicKeys()).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });

        current = null;
        await expect(client.getPublicKeys()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
        expect(getPublicKeys).toHaveBeenCalledTimes(1);
    });

    it('rejects malformed input with INVALID_INPUT before calling the wallet', async () => {
        const { wallet, account, getPublicKeys, decryptUtxos, grantView } = makeFixture();
        const client = getPrivacyRingsKeysClient(wallet, account)!;
        const invalid = { code: 'INVALID_INPUT' };

        await expect(client.getPublicKeys({ version: 'v2' as 'v1' })).rejects.toMatchObject(invalid);
        await expect(client.grantView({ durationSeconds: 0 })).rejects.toMatchObject(invalid);
        await expect(client.decryptUtxos({ requests: 'nope' as unknown as [] })).rejects.toMatchObject(invalid);
        await expect(
            client.decryptUtxos({ requests: [{ ...decryptRequest(), salt: new Uint8Array(15) }] })
        ).rejects.toMatchObject(invalid);
        await expect(client.decryptUtxos({ requests: [{ ...decryptRequest(), slotIndex: -1 }] })).rejects.toMatchObject(
            invalid
        );

        expect(getPublicKeys).not.toHaveBeenCalled();
        expect(decryptUtxos).not.toHaveBeenCalled();
        expect(grantView).not.toHaveBeenCalled();
    });

    it('rejects malformed decryptUtxos and grantView output with INVALID_OUTPUT', async () => {
        const { wallet, account, decryptUtxos, grantView } = makeFixture();
        const client = getPrivacyRingsKeysClient(wallet, account)!;
        const invalid = { code: 'INVALID_OUTPUT' };
        const nullifierSecret = new Uint8Array(PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH);

        decryptUtxos.mockResolvedValueOnce({ plaintexts: [], nullifierSecret });
        await expect(client.decryptUtxos({ requests: [decryptRequest()] })).rejects.toMatchObject(invalid);

        decryptUtxos.mockResolvedValueOnce({ plaintexts: [new Uint8Array(12)], nullifierSecret });
        await expect(client.decryptUtxos({ requests: [decryptRequest()] })).rejects.toMatchObject(invalid);

        decryptUtxos.mockResolvedValueOnce({ plaintexts: [new Uint8Array(13)], nullifierSecret: new Uint8Array(30) });
        await expect(client.decryptUtxos({ requests: [decryptRequest()] })).rejects.toMatchObject(invalid);

        decryptUtxos.mockResolvedValueOnce({ plaintexts: [undefined] as never, nullifierSecret });
        await expect(client.decryptUtxos({ requests: [decryptRequest()] })).resolves.toMatchObject({
            plaintexts: [undefined],
        });

        grantView.mockResolvedValueOnce({ expiresAt: 0 });
        await expect(client.grantView({ durationSeconds: 60 })).rejects.toMatchObject(invalid);
    });

    it('never surfaces errors thrown by wallet getters', async () => {
        const { wallet, account, feature, getPublicKeys } = makeFixture(['v1']);
        const client = getPrivacyRingsKeysClient(wallet, account)!;

        getPublicKeys.mockResolvedValueOnce({
            get privacyRingsAddress(): Uint8Array {
                throw new Error('secret from output getter');
            },
            version: 'v1',
        });
        const outputError = await client.getPublicKeys().catch((e: unknown) => e);
        expect(outputError).toBeInstanceOf(PrivacyRingsKeysError);
        expect(outputError).toMatchObject({ code: 'INVALID_OUTPUT' });
        expect((outputError as Error).message).not.toContain('secret');

        let poisoned = false;
        Object.defineProperty(wallet, 'features', {
            get() {
                if (poisoned) throw new Error('secret from features getter');
                return { [PrivacyRingsKey]: feature };
            },
        });
        poisoned = true;
        const featuresError = await client.getPublicKeys().catch((e: unknown) => e);
        expect(featuresError).toBeInstanceOf(PrivacyRingsKeysError);
        expect(featuresError).toMatchObject({ code: 'WALLET_FAILED' });
        expect((featuresError as Error).message).not.toContain('secret');

        expect(getPrivacyRingsKeysSupportedVersions(wallet, account)).toBeUndefined();
        expect(getPrivacyRingsKeysClient(wallet, account)).toBeUndefined();
    });
});

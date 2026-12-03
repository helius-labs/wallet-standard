import {
    type WalletAdapterCompatibleStandardWallet,
    WalletAccountError,
    WalletConfigError,
    WalletError,
    WalletNotConnectedError,
} from '@solana/wallet-adapter-base';
import {
    DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION,
    PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH,
    SolanaSignMessage,
    SolanaSignTransaction,
    type PrivacyRingsKeyDerivationVersion,
    type DecryptRequest,
    type GetPublicKeysOutput,
    PrivacyRingsKey,
    type PrivacyRingsKeyFeature,
} from '@solana/wallet-standard-features';
import { PublicKey } from '@solana/web3.js';
import { runInNewContext } from 'node:vm';
import type { WalletAccount } from '@wallet-standard/base';
import { StandardConnect, StandardEvents, type StandardEventsListeners } from '@wallet-standard/features';
import { StandardWalletAdapter } from '../adapter.js';
import {
    type DecryptPrivacyRingsUtxosInput,
    type GetPrivacyRingsPublicKeysInput,
    type GrantPrivacyRingsViewInput,
    WalletPrivacyRingsKeysError,
} from '../privacyRingsKeys.js';

const publicKey = new PublicKey('Foo11111111111111111111111111111111111111111');
const expiresAt = 1_700_000_060_000;

function taggedKey(fill: number): Uint8Array {
    const key = new Uint8Array(33).fill(fill);
    key[0] = 0x04;
    return key;
}

function privacyRingsAddress(
    viewingPublicKey: Uint8Array,
    signerPublicKey: Uint8Array = publicKey.toBytes(),
    scheme = 0x01,
    padding = 0x00
): Uint8Array {
    const address = new Uint8Array(99).fill(1);
    address[0] = scheme;
    address.set(signerPublicKey, 1);
    address[33] = padding;
    address.set(viewingPublicKey, 66);
    return address;
}

function makePublicKeys(
    version: PrivacyRingsKeyDerivationVersion = DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION
): GetPublicKeysOutput {
    return {
        privacyRingsAddress: privacyRingsAddress(taggedKey(2)),
        version,
    };
}

function makeNullifierSecret(fill = 7): Uint8Array {
    return new Uint8Array(PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH).fill(fill);
}

function decryptRequest(overrides: Partial<Record<keyof DecryptRequest, unknown>> = {}): DecryptRequest {
    return {
        ciphertext: new Uint8Array(13).fill(5),
        viewingPublicKey: taggedKey(2),
        txViewingPublicKey: taggedKey(4),
        salt: new Uint8Array(16),
        slotIndex: 0,
        ...overrides,
    } as DecryptRequest;
}

describe('StandardWalletAdapter Privacy Rings keys', () => {
    let adapter: StandardWalletAdapter;
    let wallet: WalletAdapterCompatibleStandardWallet;
    let account: WalletAccount;
    let getPublicKeys: jest.Mock;
    let decryptUtxos: jest.Mock;
    let grantView: jest.Mock;
    let signMessage: jest.Mock;
    let onError: jest.Mock;
    let feature: PrivacyRingsKeyFeature[typeof PrivacyRingsKey];
    let change: StandardEventsListeners['change'];
    let publicKeysV1: GetPublicKeysOutput;
    let nullifierSecret: Uint8Array;

    const methods = ['getPrivacyRingsPublicKeys', 'decryptPrivacyRingsUtxos', 'grantPrivacyRingsView'] as const;

    beforeEach(async () => {
        publicKeysV1 = makePublicKeys('v1');
        nullifierSecret = makeNullifierSecret();
        account = {
            address: publicKey.toBase58(),
            publicKey: publicKey.toBytes(),
            chains: ['solana:devnet'],
            features: [PrivacyRingsKey, SolanaSignMessage, SolanaSignTransaction],
        };
        getPublicKeys = jest.fn(async ({ version }: { version?: PrivacyRingsKeyDerivationVersion }) =>
            version === 'v0' ? makePublicKeys('v0') : publicKeysV1
        );
        decryptUtxos = jest.fn(async ({ requests }: { requests: DecryptRequest[] }) => ({
            plaintexts: requests.map((request) => new Uint8Array(request.ciphertext.length).fill(6)),
            nullifierSecret,
        }));
        grantView = jest.fn(async () => ({ expiresAt }));
        signMessage = jest.fn();
        feature = { version: '1.0.0', supportedVersions: ['v1', 'v0'], getPublicKeys, decryptUtxos, grantView };
        wallet = {
            version: '1.0.0',
            name: 'Test wallet',
            icon: 'data:image/png;base64,',
            chains: ['solana:devnet'],
            accounts: [account],
            features: {
                [StandardConnect]: { version: '1.0.0', connect: jest.fn() },
                [StandardEvents]: {
                    version: '1.0.0',
                    on: (_event, listener) => {
                        change = listener;
                        return jest.fn();
                    },
                },
                [SolanaSignTransaction]: {
                    version: '1.0.0',
                    supportedTransactionVersions: ['legacy'],
                    signTransaction: jest.fn(),
                },
                [SolanaSignMessage]: { version: '1.0.0', signMessage },
                ...{ [PrivacyRingsKey]: feature },
            },
        };
        adapter = new StandardWalletAdapter({ wallet });
        onError = jest.fn();
        adapter.on('error', onError);
        await adapter.connect();
    });

    afterEach(() => adapter.destroy());

    function expectNoMethods() {
        for (const method of methods) expect(method in adapter).toBe(false);
        expect(adapter.supportedPrivacyRingsKeyDerivationVersions).toBeUndefined();
    }

    function expectNoWalletCalls() {
        expect(getPublicKeys).not.toHaveBeenCalled();
        expect(decryptUtxos).not.toHaveBeenCalled();
        expect(grantView).not.toHaveBeenCalled();
    }

    describe('feature detection', () => {
        it('exposes all three methods and frozen supportedVersions after connecting', () => {
            for (const method of methods) expect(typeof adapter[method]).toBe('function');
            expect(adapter.supportedPrivacyRingsKeyDerivationVersions).toEqual(['v1', 'v0']);
            expect(Object.isFrozen(adapter.supportedPrivacyRingsKeyDerivationVersions)).toBe(true);
        });

        it('keeps known versions and ignores unknown future string versions', () => {
            Object.assign(feature, { supportedVersions: ['v1', 'v2', 'v1'] });
            change({ features: wallet.features });
            expect(adapter.supportedPrivacyRingsKeyDerivationVersions).toEqual(['v1']);
            for (const method of methods) expect(typeof adapter[method]).toBe('function');
        });

        it.each([
            undefined,
            null,
            {},
            {
                version: '2.0.0',
                supportedVersions: ['v1'],
                getPublicKeys: jest.fn(),
                decryptUtxos: jest.fn(),
                grantView: jest.fn(),
            },
            { version: '1.0.0', supportedVersions: ['v1'], getPublicKeys: jest.fn(), decryptUtxos: jest.fn() },
            { version: '1.0.0', getPublicKeys: jest.fn(), decryptUtxos: jest.fn(), grantView: jest.fn() },
            {
                version: '1.0.0',
                supportedVersions: [],
                getPublicKeys: jest.fn(),
                decryptUtxos: jest.fn(),
                grantView: jest.fn(),
            },
            {
                version: '1.0.0',
                supportedVersions: ['v2'],
                getPublicKeys: jest.fn(),
                decryptUtxos: jest.fn(),
                grantView: jest.fn(),
            },
            {
                version: '1.0.0',
                supportedVersions: ['v1', 1],
                getPublicKeys: jest.fn(),
                decryptUtxos: jest.fn(),
                grantView: jest.fn(),
            },
            {
                version: '1.0.0',
                supportedVersions: 'v1',
                getPublicKeys: jest.fn(),
                decryptUtxos: jest.fn(),
                grantView: jest.fn(),
            },
        ])('does not expose unsupported or malformed features (%p)', (unsupportedFeature) => {
            Object.assign(wallet.features, { [PrivacyRingsKey]: unsupportedFeature });
            change({ features: wallet.features });
            expectNoMethods();
        });

        it('does not expose the methods for an account without the feature', () => {
            Object.assign(account, { features: [SolanaSignMessage] });
            change({ features: wallet.features });
            expectNoMethods();
        });

        it('does not use another account that advertises the feature', () => {
            const otherAccount = { ...account, address: PublicKey.default.toBase58() };
            Object.assign(account, { features: [SolanaSignMessage] });
            Object.assign(wallet, { accounts: [account, otherAccount] });
            change({ accounts: wallet.accounts, features: wallet.features });
            expectNoMethods();
        });

        it('deletes the methods when disconnected and sets them again on connect', async () => {
            await adapter.disconnect();
            expectNoMethods();
            await adapter.connect();
            for (const method of methods) expect(typeof adapter[method]).toBe('function');
        });
    });

    describe('getPrivacyRingsPublicKeys()', () => {
        it('defaults to v1 when called without input and returns a copy of the address', async () => {
            const output = await adapter.getPrivacyRingsPublicKeys?.();
            expect(output).toEqual(publicKeysV1);
            expect(output?.privacyRingsAddress).not.toBe(publicKeysV1.privacyRingsAddress);
            expect(getPublicKeys).toHaveBeenCalledWith({ account });
            expect(signMessage).not.toHaveBeenCalled();
        });

        it('forwards explicit version v0 and v1', async () => {
            const v0 = await adapter.getPrivacyRingsPublicKeys?.({ version: 'v0' });
            expect(v0?.version).toBe('v0');
            expect(getPublicKeys).toHaveBeenCalledWith({ account, version: 'v0' });

            const v1 = await adapter.getPrivacyRingsPublicKeys?.({ version: 'v1' });
            expect(v1?.version).toBe('v1');
            expect(getPublicKeys).toHaveBeenCalledWith({ account, version: 'v1' });
        });

        it('rejects a silent version fallback from the wallet', async () => {
            getPublicKeys.mockResolvedValue(makePublicKeys('v1'));
            await expect(adapter.getPrivacyRingsPublicKeys?.({ version: 'v0' })).rejects.toThrow(
                WalletPrivacyRingsKeysError
            );
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it('accepts a PDA scheme byte (0x02) matching the connected account', async () => {
            const pdaOutput = {
                privacyRingsAddress: privacyRingsAddress(taggedKey(2), publicKey.toBytes(), 0x02),
                version: 'v1' as const,
            };
            getPublicKeys.mockResolvedValue(pdaOutput);
            await expect(adapter.getPrivacyRingsPublicKeys?.()).resolves.toEqual(pdaOutput);
        });

        it.each([
            undefined,
            {},
            { privacyRingsAddress: new Uint8Array(98), version: 'v1' },
            { privacyRingsAddress: new Uint8Array(99).fill(1), version: 'v1' },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2), PublicKey.default.toBytes()), version: 'v1' },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2), publicKey.toBytes(), 0x00), version: 'v1' },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2), publicKey.toBytes(), 0x03), version: 'v1' },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2), publicKey.toBytes(), 0x01, 0x01), version: 'v1' },
            { privacyRingsAddress: Array.from(privacyRingsAddress(taggedKey(2))), version: 'v1' },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2)) },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2)), version: 'v0' },
            { privacyRingsAddress: privacyRingsAddress(taggedKey(2)), version: 'v2' },
        ])('rejects malformed wallet output (%p)', async (output) => {
            getPublicKeys.mockResolvedValue(output);
            await expect(adapter.getPrivacyRingsPublicKeys?.()).rejects.toThrow(WalletPrivacyRingsKeysError);
            expect(onError).toHaveBeenCalledTimes(1);
        });
    });

    describe('decryptPrivacyRingsUtxos()', () => {
        it('forwards the requests with the connected account and returns copies', async () => {
            const requests = [decryptRequest(), decryptRequest({ slotIndex: 1 })];
            const output = await adapter.decryptPrivacyRingsUtxos?.({ requests });
            expect(output).toEqual({
                plaintexts: [new Uint8Array(13).fill(6), new Uint8Array(13).fill(6)],
                nullifierSecret,
            });
            expect(output?.nullifierSecret).not.toBe(nullifierSecret);
            expect(decryptUtxos).toHaveBeenCalledWith({ account, requests });
        });

        it('preserves undefined entries for failed per-item decrypts', async () => {
            const requests = [decryptRequest(), decryptRequest({ slotIndex: 1 })];
            decryptUtxos.mockResolvedValue({
                plaintexts: [undefined, new Uint8Array(13).fill(6)],
                nullifierSecret,
            });
            const output = await adapter.decryptPrivacyRingsUtxos?.({ requests });
            expect(output).toEqual({
                plaintexts: [undefined, new Uint8Array(13).fill(6)],
                nullifierSecret,
            });
            expect(onError).not.toHaveBeenCalled();
        });

        it('forwards explicit version', async () => {
            const requests = [decryptRequest()];
            await adapter.decryptPrivacyRingsUtxos?.({ requests, version: 'v0' });
            expect(decryptUtxos).toHaveBeenCalledWith({ account, requests, version: 'v0' });
        });

        it('forwards an empty batch so the wallet keeps control of the prompt', async () => {
            await expect(adapter.decryptPrivacyRingsUtxos?.({ requests: [] })).resolves.toEqual({
                plaintexts: [],
                nullifierSecret,
            });
            expect(decryptUtxos).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['Uint8Array', new Uint8Array(64).fill(6)],
            ['Buffer', Buffer.alloc(64, 6)],
        ])('returns copies that do not expose the wallet buffers (%s)', async (_name, backing) => {
            decryptUtxos.mockResolvedValue({
                plaintexts: [backing.subarray(10, 23)],
                nullifierSecret: backing.subarray(25, 25 + PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH),
            });
            const output = await adapter.decryptPrivacyRingsUtxos?.({ requests: [decryptRequest()] });
            expect(output?.plaintexts[0]?.buffer).not.toBe(backing.buffer);
            expect(output?.nullifierSecret.buffer).not.toBe(backing.buffer);
            output?.plaintexts[0]?.fill(0);
            output?.nullifierSecret.fill(0);
            expect(backing.every((byte) => byte === 6)).toBe(true);
        });

        it.each([
            ['requests not an array', undefined],
            ['null request', [null]],
            ['ciphertext not bytes', [decryptRequest({ ciphertext: [1, 2, 3] })]],
            ['short viewing key', [decryptRequest({ viewingPublicKey: new Uint8Array(32).fill(4) })]],
            ['untagged viewing key', [decryptRequest({ viewingPublicKey: new Uint8Array(33) })]],
            ['untagged tx viewing key', [decryptRequest({ txViewingPublicKey: new Uint8Array(33).fill(5) })]],
            ['short salt', [decryptRequest({ salt: new Uint8Array(15) })]],
            ['negative slot', [decryptRequest({ slotIndex: -1 })]],
            ['fractional slot', [decryptRequest({ slotIndex: 1.5 })]],
            ['slot above u32', [decryptRequest({ slotIndex: 2 ** 32 })]],
            ['one bad request in a batch', [decryptRequest(), decryptRequest({ salt: new Uint8Array(17) })]],
        ])('rejects malformed input before contacting the wallet (%s)', async (_name, requests) => {
            await expect(
                adapter.decryptPrivacyRingsUtxos?.({ requests } as unknown as DecryptPrivacyRingsUtxosInput)
            ).rejects.toThrow(WalletConfigError);
            expectNoWalletCalls();
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['missing output', undefined],
            ['plaintexts not an array', { plaintexts: new Uint8Array(13), nullifierSecret: makeNullifierSecret() }],
            ['too few plaintexts', { plaintexts: [], nullifierSecret: makeNullifierSecret() }],
            [
                'too many plaintexts',
                { plaintexts: [new Uint8Array(13), new Uint8Array(13)], nullifierSecret: makeNullifierSecret() },
            ],
            ['wrong plaintext length', { plaintexts: [new Uint8Array(12)], nullifierSecret: makeNullifierSecret() }],
            ['null plaintext', { plaintexts: [null], nullifierSecret: makeNullifierSecret() }],
            ['plaintext not bytes', { plaintexts: [Array(13).fill(0)], nullifierSecret: makeNullifierSecret() }],
            ['missing nullifierSecret', { plaintexts: [new Uint8Array(13)] }],
            ['short nullifierSecret', { plaintexts: [new Uint8Array(13)], nullifierSecret: new Uint8Array(30) }],
            ['long nullifierSecret', { plaintexts: [new Uint8Array(13)], nullifierSecret: new Uint8Array(32) }],
            ['nullifierSecret not bytes', { plaintexts: [new Uint8Array(13)], nullifierSecret: Array(31).fill(0) }],
        ])('rejects malformed wallet output (%s)', async (_name, output) => {
            decryptUtxos.mockResolvedValue(output);
            await expect(adapter.decryptPrivacyRingsUtxos?.({ requests: [decryptRequest()] })).rejects.toThrow(
                WalletPrivacyRingsKeysError
            );
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it('passes the wallet a copy of the validated requests, not the caller objects', async () => {
            const ciphertext = new Uint8Array(13).fill(5);
            let reads = 0;
            const request = {
                ...decryptRequest({ ciphertext }),
                get slotIndex() {
                    reads += 1;
                    return reads === 1 ? 0 : 5;
                },
            };
            await adapter.decryptPrivacyRingsUtxos?.({ requests: [request] as unknown as DecryptRequest[] });
            const forwarded = decryptUtxos.mock.calls[0]?.[0]?.requests?.[0];
            expect(forwarded).not.toBe(request);
            expect(forwarded.ciphertext).not.toBe(ciphertext);
            expect(forwarded).toEqual({ ...decryptRequest({ ciphertext }), slotIndex: 0 });
            expect(Object.getOwnPropertyDescriptor(forwarded, 'slotIndex')?.get).toBeUndefined();
        });

        it.each([
            ['spoofed toStringTag', { [Symbol.toStringTag]: 'Uint8Array', length: 13 }],
            ['DataView', new DataView(new ArrayBuffer(13))],
        ])('rejects a ciphertext that only looks like a Uint8Array (%s)', async (_name, ciphertext) => {
            await expect(
                adapter.decryptPrivacyRingsUtxos?.({
                    requests: [decryptRequest({ ciphertext })],
                })
            ).rejects.toThrow(WalletConfigError);
            expectNoWalletCalls();
        });

        it('accepts a Uint8Array from another realm', async () => {
            const foreignPlaintext = runInNewContext('new Uint8Array(13).fill(6)') as Uint8Array;
            const foreignNullifier = runInNewContext('new Uint8Array(31).fill(7)') as Uint8Array;
            expect(foreignPlaintext instanceof Uint8Array).toBe(false);
            decryptUtxos.mockResolvedValue({ plaintexts: [foreignPlaintext], nullifierSecret: foreignNullifier });
            const output = await adapter.decryptPrivacyRingsUtxos?.({ requests: [decryptRequest()] });
            expect(output?.plaintexts[0]).toEqual(new Uint8Array(13).fill(6));
            expect(output?.plaintexts[0] instanceof Uint8Array).toBe(true);
            expect(output?.nullifierSecret).toEqual(new Uint8Array(31).fill(7));
            expect(output?.nullifierSecret instanceof Uint8Array).toBe(true);
        });
    });

    describe('grantPrivacyRingsView()', () => {
        it('forwards durationSeconds and optional version', async () => {
            await expect(adapter.grantPrivacyRingsView?.({ durationSeconds: 30 * 60 })).resolves.toEqual({ expiresAt });
            expect(grantView).toHaveBeenCalledWith({ account, durationSeconds: 30 * 60 });

            await expect(adapter.grantPrivacyRingsView?.({ durationSeconds: 60, version: 'v0' })).resolves.toEqual({
                expiresAt,
            });
            expect(grantView).toHaveBeenCalledWith({ account, durationSeconds: 60, version: 'v0' });
        });

        it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, '60', undefined])(
            'rejects invalid durationSeconds (%p) before contacting the wallet',
            async (durationSeconds) => {
                await expect(
                    adapter.grantPrivacyRingsView?.({ durationSeconds } as unknown as GrantPrivacyRingsViewInput)
                ).rejects.toThrow(WalletConfigError);
                expectNoWalletCalls();
            }
        );

        it.each([undefined, {}, { expiresAt: 0 }, { expiresAt: -1 }, { expiresAt: Number.NaN }, { expiresAt: '1' }])(
            'rejects malformed wallet output (%p)',
            async (output) => {
                grantView.mockResolvedValue(output);
                await expect(adapter.grantPrivacyRingsView?.({ durationSeconds: 60 })).rejects.toThrow(
                    WalletPrivacyRingsKeysError
                );
            }
        );
    });

    describe('shared checks', () => {
        const calls = {
            getPrivacyRingsPublicKeys: (a: StandardWalletAdapter, version?: unknown) =>
                a.getPrivacyRingsPublicKeys?.(
                    version === undefined ? undefined : ({ version } as unknown as GetPrivacyRingsPublicKeysInput)
                ),
            decryptPrivacyRingsUtxos: (a: StandardWalletAdapter, version?: unknown) =>
                a.decryptPrivacyRingsUtxos?.(
                    version === undefined
                        ? { requests: [decryptRequest()] }
                        : ({
                              requests: [decryptRequest()],
                              version,
                          } as unknown as DecryptPrivacyRingsUtxosInput)
                ),
            grantPrivacyRingsView: (a: StandardWalletAdapter, version?: unknown) =>
                a.grantPrivacyRingsView?.(
                    version === undefined
                        ? { durationSeconds: 60 }
                        : ({
                              durationSeconds: 60,
                              version,
                          } as unknown as GrantPrivacyRingsViewInput)
                ),
        };
        const walletMethod = {
            getPrivacyRingsPublicKeys: 'getPublicKeys',
            decryptPrivacyRingsUtxos: 'decryptUtxos',
            grantPrivacyRingsView: 'grantView',
        } as const;
        const cases = methods.map((method) => [method] as const);

        it.each(cases)('%s rejects an unknown version before contacting the wallet', async (method) => {
            await expect(calls[method](adapter, 'v2')).rejects.toThrow(WalletConfigError);
            expectNoWalletCalls();
        });

        it.each(cases)('%s rejects a version not in supportedVersions before contacting the wallet', async (method) => {
            Object.assign(feature, { supportedVersions: ['v1'] });
            await expect(calls[method](adapter, 'v0')).rejects.toThrow(WalletConfigError);
            expectNoWalletCalls();
        });

        it.each(cases)('%s rejects omitted default version v1 when wallet only advertises v0', async (method) => {
            Object.assign(feature, { supportedVersions: ['v0'] });
            await expect(calls[method](adapter)).rejects.toThrow(WalletConfigError);
            expectNoWalletCalls();
        });

        it.each(cases)('%s checks connection state again on a saved callback', async (method) => {
            const saved = adapter[method]?.bind(adapter);
            await adapter.disconnect();
            Object.assign(adapter, { [method]: saved });
            await expect(calls[method](adapter)).rejects.toThrow(WalletNotConnectedError);
            expectNoWalletCalls();
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it.each(cases)('%s rechecks account capabilities on a saved callback', async (method) => {
            const saved = adapter[method]?.bind(adapter);
            Object.assign(account, { features: [] });
            change({ features: wallet.features });
            Object.assign(adapter, { [method]: saved });
            await expect(calls[method](adapter)).rejects.toThrow(WalletAccountError);
            expectNoWalletCalls();
        });

        it.each(cases)('%s rechecks the feature version on a saved callback', async (method) => {
            const saved = adapter[method]?.bind(adapter);
            Object.assign(feature, { version: '2.0.0' });
            change({ features: wallet.features });
            Object.assign(adapter, { [method]: saved });
            await expect(calls[method](adapter)).rejects.toThrow(WalletConfigError);
            expectNoWalletCalls();
        });

        it.each(cases)('%s discards the result if the account changes during approval', async (method) => {
            const mock = { getPublicKeys, decryptUtxos, grantView }[walletMethod[method]];
            const original = mock.getMockImplementation();
            mock.mockImplementation(async (input: unknown) => {
                Object.assign(wallet, { accounts: [{ ...account, address: PublicKey.default.toBase58() }] });
                change({ accounts: wallet.accounts });
                return original ? original(input) : publicKeysV1;
            });
            await expect(calls[method](adapter)).rejects.toThrow(WalletAccountError);
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it.each(cases)('%s keeps the result if the wallet replaces the account object', async (method) => {
            const mock = { getPublicKeys, decryptUtxos, grantView }[walletMethod[method]];
            const original = mock.getMockImplementation();
            mock.mockImplementation(async (input: unknown) => {
                Object.assign(wallet, { accounts: [{ ...account }] });
                change({ accounts: wallet.accounts });
                return original ? original(input) : publicKeysV1;
            });
            await expect(calls[method](adapter)).resolves.toBeDefined();
            expect(onError).not.toHaveBeenCalled();
        });

        it.each(cases)('%s discards the result if the wallet disconnects while prompting', async (method) => {
            const mock = { getPublicKeys, decryptUtxos, grantView }[walletMethod[method]];
            mock.mockImplementation(async () => {
                await adapter.disconnect();
                return publicKeysV1;
            });
            await expect(calls[method](adapter)).rejects.toThrow(WalletNotConnectedError);
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it.each(
            methods.flatMap((method) => [
                [method, new Error('secret material')] as const,
                [method, new WalletError('secret material', new Uint8Array(32))] as const,
            ])
        )('%s drops wallet error details (%p)', async (method, cause) => {
            const mock = { getPublicKeys, decryptUtxos, grantView }[walletMethod[method]];
            mock.mockRejectedValue(cause);
            const result = calls[method](adapter);
            await expect(result).rejects.toThrow('Wallet denied or failed the Privacy Rings keys request');
            expect(mock).toHaveBeenCalledTimes(1);
            expect(signMessage).not.toHaveBeenCalled();
            const error = onError.mock.calls.at(0)?.at(0);
            expect(error).toBeInstanceOf(WalletPrivacyRingsKeysError);
            expect(error.message).not.toContain('secret');
            expect(error.error).toBeUndefined();
            await expect(result).rejects.toBe(error);
        });
    });
});

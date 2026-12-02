import {
    BaseWalletAdapter,
    type WalletAdapterCompatibleStandardWallet,
    WalletAccountError,
    WalletConfigError,
    WalletError,
    type WalletName,
    WalletNotConnectedError,
    WalletReadyState,
} from '@solana/wallet-adapter-base';
import {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SolanaSignMessage,
    SolanaSignTransaction,
    type ShieldedDerivationMessageVersion,
    type TSPPDecryptRequest,
    TSPPShieldedKeys,
    type TSPPShieldedKeysFeature,
} from '@solana/wallet-standard-features';
import { PublicKey } from '@solana/web3.js';
import { runInNewContext } from 'node:vm';
import type { WalletAccount } from '@wallet-standard/base';
import { StandardConnect, StandardEvents, type StandardEventsListeners } from '@wallet-standard/features';
import { StandardWalletAdapter } from '../adapter.js';
import {
    type DecryptShieldedUtxosInput,
    type DecryptShieldedUtxosOutput,
    type GetShieldedPublicKeysInput,
    type GetShieldedPublicKeysOutput,
    type GrantShieldedViewInput,
    type GrantShieldedViewOutput,
    WalletShieldedKeysError,
} from '../shieldedKeys.js';
import { SolanaWalletAdapterWallet } from '../wallet.js';

const publicKey = new PublicKey('Foo11111111111111111111111111111111111111111');
const expiresAt = 1_700_000_060_000;

function taggedKey(fill: number): Uint8Array {
    const key = new Uint8Array(33).fill(fill);
    key[0] = 0x04;
    return key;
}

function shieldedAddress(viewingPublicKey: Uint8Array): Uint8Array {
    const address = new Uint8Array(99).fill(1);
    address.set(viewingPublicKey, 66);
    return address;
}

function makePublicKeys(
    derivationMessageVersion: ShieldedDerivationMessageVersion = DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
): GetShieldedPublicKeysOutput {
    return {
        shieldedAddress: shieldedAddress(taggedKey(2)),
        derivationMessageVersion,
    };
}

function makeNullifierSecret(fill = 7): Uint8Array {
    return new Uint8Array(SHIELDED_NULLIFIER_SECRET_LENGTH).fill(fill);
}

function decryptRequest(overrides: Partial<Record<keyof TSPPDecryptRequest, unknown>> = {}): TSPPDecryptRequest {
    return {
        ciphertext: new Uint8Array(13).fill(5),
        viewingPublicKey: taggedKey(2),
        txViewingPublicKey: taggedKey(4),
        salt: new Uint8Array(16),
        slotIndex: 0,
        label: 'transfer',
        ...overrides,
    } as TSPPDecryptRequest;
}

describe('StandardWalletAdapter shielded keys', () => {
    let adapter: StandardWalletAdapter;
    let wallet: WalletAdapterCompatibleStandardWallet;
    let account: WalletAccount;
    let getPublicKeys: jest.Mock;
    let decryptUtxos: jest.Mock;
    let grantView: jest.Mock;
    let signMessage: jest.Mock;
    let onError: jest.Mock;
    let feature: TSPPShieldedKeysFeature[typeof TSPPShieldedKeys];
    let change: StandardEventsListeners['change'];
    let publicKeysV1: GetShieldedPublicKeysOutput;
    let nullifierSecret: Uint8Array;

    const methods = ['getShieldedPublicKeys', 'decryptShieldedUtxos', 'grantShieldedView'] as const;

    beforeEach(async () => {
        publicKeysV1 = makePublicKeys('v1');
        nullifierSecret = makeNullifierSecret();
        account = {
            address: publicKey.toBase58(),
            publicKey: publicKey.toBytes(),
            chains: ['solana:devnet'],
            features: [TSPPShieldedKeys, SolanaSignMessage, SolanaSignTransaction],
        };
        getPublicKeys = jest.fn(
            async ({ derivationMessageVersion }: { derivationMessageVersion?: ShieldedDerivationMessageVersion }) =>
                derivationMessageVersion === 'v0' ? makePublicKeys('v0') : publicKeysV1
        );
        decryptUtxos = jest.fn(async ({ requests }: { requests: TSPPDecryptRequest[] }) => ({
            plaintexts: requests.map((request) => new Uint8Array(request.ciphertext.length).fill(6)),
            nullifierSecret,
        }));
        grantView = jest.fn(async () => ({ expiresAt }));
        signMessage = jest.fn();
        feature = { version: '1.0.0', getPublicKeys, decryptUtxos, grantView };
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
                ...{ [TSPPShieldedKeys]: feature },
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
    }

    function expectNoWalletCalls() {
        expect(getPublicKeys).not.toHaveBeenCalled();
        expect(decryptUtxos).not.toHaveBeenCalled();
        expect(grantView).not.toHaveBeenCalled();
    }

    describe('feature detection', () => {
        it('exposes all three methods after connecting', () => {
            for (const method of methods) expect(typeof adapter[method]).toBe('function');
        });

        it.each([
            undefined,
            null,
            {},
            { version: '2.0.0', getPublicKeys: jest.fn(), decryptUtxos: jest.fn(), grantView: jest.fn() },
            { version: '1.0.0', getPublicKeys: jest.fn(), decryptUtxos: jest.fn() },
        ])('does not expose unsupported or malformed features (%p)', (unsupportedFeature) => {
            Object.assign(wallet.features, { [TSPPShieldedKeys]: unsupportedFeature });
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

    describe('getShieldedPublicKeys()', () => {
        it('defaults to v1 when called without input and returns a copy of the address', async () => {
            const output = await adapter.getShieldedPublicKeys?.();
            expect(output).toEqual(publicKeysV1);
            expect(output?.shieldedAddress).not.toBe(publicKeysV1.shieldedAddress);
            expect(getPublicKeys).toHaveBeenCalledWith({ account });
            expect(signMessage).not.toHaveBeenCalled();
        });

        it('forwards explicit derivationMessageVersion v0 and v1', async () => {
            const v0 = await adapter.getShieldedPublicKeys?.({ derivationMessageVersion: 'v0' });
            expect(v0?.derivationMessageVersion).toBe('v0');
            expect(getPublicKeys).toHaveBeenCalledWith({ account, derivationMessageVersion: 'v0' });

            const v1 = await adapter.getShieldedPublicKeys?.({ derivationMessageVersion: 'v1' });
            expect(v1?.derivationMessageVersion).toBe('v1');
            expect(getPublicKeys).toHaveBeenCalledWith({ account, derivationMessageVersion: 'v1' });
        });

        it('rejects a silent derivationMessageVersion fallback from the wallet', async () => {
            getPublicKeys.mockResolvedValue(makePublicKeys('v1'));
            await expect(adapter.getShieldedPublicKeys?.({ derivationMessageVersion: 'v0' })).rejects.toThrow(
                WalletShieldedKeysError
            );
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it.each([
            undefined,
            {},
            { shieldedAddress: new Uint8Array(98), derivationMessageVersion: 'v1' },
            { shieldedAddress: new Uint8Array(99).fill(1), derivationMessageVersion: 'v1' },
            { shieldedAddress: Array.from(shieldedAddress(taggedKey(2))), derivationMessageVersion: 'v1' },
            { shieldedAddress: shieldedAddress(taggedKey(2)) },
            { shieldedAddress: shieldedAddress(taggedKey(2)), derivationMessageVersion: 'v0' },
            { shieldedAddress: shieldedAddress(taggedKey(2)), derivationMessageVersion: 'v2' },
        ])('rejects malformed wallet output (%p)', async (output) => {
            getPublicKeys.mockResolvedValue(output);
            await expect(adapter.getShieldedPublicKeys?.()).rejects.toThrow(WalletShieldedKeysError);
            expect(onError).toHaveBeenCalledTimes(1);
        });
    });

    describe('decryptShieldedUtxos()', () => {
        it('forwards the requests with the connected account and returns copies', async () => {
            const requests = [decryptRequest(), decryptRequest({ label: 'ringDeposit' })];
            const output = await adapter.decryptShieldedUtxos?.({ requests });
            expect(output).toEqual({
                plaintexts: [new Uint8Array(13).fill(6), new Uint8Array(13).fill(6)],
                nullifierSecret,
            });
            expect(output?.nullifierSecret).not.toBe(nullifierSecret);
            expect(decryptUtxos).toHaveBeenCalledWith({ account, requests });
        });

        it('forwards explicit derivationMessageVersion', async () => {
            const requests = [decryptRequest()];
            await adapter.decryptShieldedUtxos?.({ requests, derivationMessageVersion: 'v0' });
            expect(decryptUtxos).toHaveBeenCalledWith({ account, requests, derivationMessageVersion: 'v0' });
        });

        it('forwards an empty batch so the wallet keeps control of the prompt', async () => {
            await expect(adapter.decryptShieldedUtxos?.({ requests: [] })).resolves.toEqual({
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
                nullifierSecret: backing.subarray(25, 25 + SHIELDED_NULLIFIER_SECRET_LENGTH),
            });
            const output = await adapter.decryptShieldedUtxos?.({ requests: [decryptRequest()] });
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
            ['unknown label', [decryptRequest({ label: 'merge' })]],
            ['ring deposit with nonzero slot', [decryptRequest({ label: 'ringDeposit', slotIndex: 1 })]],
            ['one bad request in a batch', [decryptRequest(), decryptRequest({ salt: new Uint8Array(17) })]],
        ])('rejects malformed input before contacting the wallet (%s)', async (_name, requests) => {
            await expect(
                adapter.decryptShieldedUtxos?.({ requests } as unknown as DecryptShieldedUtxosInput)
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
            ['plaintext not bytes', { plaintexts: [Array(13).fill(0)], nullifierSecret: makeNullifierSecret() }],
            ['missing nullifierSecret', { plaintexts: [new Uint8Array(13)] }],
            ['short nullifierSecret', { plaintexts: [new Uint8Array(13)], nullifierSecret: new Uint8Array(30) }],
            ['long nullifierSecret', { plaintexts: [new Uint8Array(13)], nullifierSecret: new Uint8Array(32) }],
            ['nullifierSecret not bytes', { plaintexts: [new Uint8Array(13)], nullifierSecret: Array(31).fill(0) }],
        ])('rejects malformed wallet output (%s)', async (_name, output) => {
            decryptUtxos.mockResolvedValue(output);
            await expect(adapter.decryptShieldedUtxos?.({ requests: [decryptRequest()] })).rejects.toThrow(
                WalletShieldedKeysError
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
                get label() {
                    return reads <= 1 ? 'transfer' : 'ringDeposit';
                },
            };
            await adapter.decryptShieldedUtxos?.({ requests: [request] as unknown as TSPPDecryptRequest[] });
            const forwarded = decryptUtxos.mock.calls[0]?.[0]?.requests?.[0];
            expect(forwarded).not.toBe(request);
            expect(forwarded.ciphertext).not.toBe(ciphertext);
            expect(forwarded).toEqual({ ...decryptRequest({ ciphertext }), slotIndex: 0, label: 'transfer' });
            expect(Object.getOwnPropertyDescriptor(forwarded, 'slotIndex')?.get).toBeUndefined();
        });

        it.each([
            ['spoofed toStringTag', { [Symbol.toStringTag]: 'Uint8Array', length: 13 }],
            ['DataView', new DataView(new ArrayBuffer(13))],
        ])('rejects a ciphertext that only looks like a Uint8Array (%s)', async (_name, ciphertext) => {
            await expect(
                adapter.decryptShieldedUtxos?.({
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
            const output = await adapter.decryptShieldedUtxos?.({ requests: [decryptRequest()] });
            expect(output?.plaintexts[0]).toEqual(new Uint8Array(13).fill(6));
            expect(output?.plaintexts[0] instanceof Uint8Array).toBe(true);
            expect(output?.nullifierSecret).toEqual(new Uint8Array(31).fill(7));
            expect(output?.nullifierSecret instanceof Uint8Array).toBe(true);
        });
    });

    describe('grantShieldedView()', () => {
        it('forwards durationSeconds and optional derivationMessageVersion', async () => {
            await expect(adapter.grantShieldedView?.({ durationSeconds: 30 * 60 })).resolves.toEqual({ expiresAt });
            expect(grantView).toHaveBeenCalledWith({ account, durationSeconds: 30 * 60 });

            await expect(
                adapter.grantShieldedView?.({ durationSeconds: 60, derivationMessageVersion: 'v0' })
            ).resolves.toEqual({ expiresAt });
            expect(grantView).toHaveBeenCalledWith({ account, durationSeconds: 60, derivationMessageVersion: 'v0' });
        });

        it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, '60', undefined])(
            'rejects invalid durationSeconds (%p) before contacting the wallet',
            async (durationSeconds) => {
                await expect(
                    adapter.grantShieldedView?.({ durationSeconds } as unknown as GrantShieldedViewInput)
                ).rejects.toThrow(WalletConfigError);
                expectNoWalletCalls();
            }
        );

        it.each([undefined, {}, { expiresAt: 0 }, { expiresAt: -1 }, { expiresAt: Number.NaN }, { expiresAt: '1' }])(
            'rejects malformed wallet output (%p)',
            async (output) => {
                grantView.mockResolvedValue(output);
                await expect(adapter.grantShieldedView?.({ durationSeconds: 60 })).rejects.toThrow(
                    WalletShieldedKeysError
                );
            }
        );
    });

    describe('shared checks', () => {
        const calls = {
            getShieldedPublicKeys: (a: StandardWalletAdapter, version?: unknown) =>
                a.getShieldedPublicKeys?.(
                    version === undefined
                        ? undefined
                        : ({ derivationMessageVersion: version } as unknown as GetShieldedPublicKeysInput)
                ),
            decryptShieldedUtxos: (a: StandardWalletAdapter, version?: unknown) =>
                a.decryptShieldedUtxos?.(
                    version === undefined
                        ? { requests: [decryptRequest()] }
                        : ({
                              requests: [decryptRequest()],
                              derivationMessageVersion: version,
                          } as unknown as DecryptShieldedUtxosInput)
                ),
            grantShieldedView: (a: StandardWalletAdapter, version?: unknown) =>
                a.grantShieldedView?.(
                    version === undefined
                        ? { durationSeconds: 60 }
                        : ({
                              durationSeconds: 60,
                              derivationMessageVersion: version,
                          } as unknown as GrantShieldedViewInput)
                ),
        };
        const walletMethod = {
            getShieldedPublicKeys: 'getPublicKeys',
            decryptShieldedUtxos: 'decryptUtxos',
            grantShieldedView: 'grantView',
        } as const;
        const cases = methods.map((method) => [method] as const);

        it.each(cases)(
            '%s rejects an unknown derivationMessageVersion before contacting the wallet',
            async (method) => {
                await expect(calls[method](adapter, 'v2')).rejects.toThrow(WalletConfigError);
                expectNoWalletCalls();
            }
        );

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
            await expect(result).rejects.toThrow('Wallet denied or failed the shielded keys request');
            expect(mock).toHaveBeenCalledTimes(1);
            expect(signMessage).not.toHaveBeenCalled();
            const error = onError.mock.calls.at(0)?.at(0);
            expect(error).toBeInstanceOf(WalletShieldedKeysError);
            expect(error.message).not.toContain('secret');
            expect(error.error).toBeUndefined();
            await expect(result).rejects.toBe(error);
        });
    });
});

describe('SolanaWalletAdapterWallet shielded keys feature', () => {
    const publicKeysV1 = makePublicKeys('v1');
    const nullifierSecret = makeNullifierSecret(9);

    class LegacyAdapter extends BaseWalletAdapter {
        name = 'Legacy wallet' as WalletName;
        url = 'https://example.com';
        icon = 'data:image/png;base64,';
        readyState = WalletReadyState.Installed;
        publicKey: PublicKey | null = publicKey;
        connecting = false;
        supportedTransactionVersions = null;
        sendTransaction = jest.fn();
        signMessage = jest.fn();
        getShieldedPublicKeys?: (input?: GetShieldedPublicKeysInput) => Promise<GetShieldedPublicKeysOutput> = jest.fn(
            async (input) => makePublicKeys(input?.derivationMessageVersion ?? 'v1')
        );
        decryptShieldedUtxos?: (input: DecryptShieldedUtxosInput) => Promise<DecryptShieldedUtxosOutput> = jest.fn(
            async ({ requests }) => ({
                plaintexts: requests.map((r) => new Uint8Array(r.ciphertext.length).fill(9)),
                nullifierSecret,
            })
        );
        grantShieldedView?: (input: GrantShieldedViewInput) => Promise<GrantShieldedViewOutput> = jest.fn(async () => ({
            expiresAt,
        }));

        async connect(): Promise<void> {
            this.publicKey = publicKey;
            this.emit('connect', publicKey);
        }

        async disconnect(): Promise<void> {
            this.publicKey = null;
            this.emit('disconnect');
        }
    }

    let legacy: LegacyAdapter;
    let wallet: SolanaWalletAdapterWallet;

    beforeEach(() => {
        legacy = new LegacyAdapter();
        wallet = new SolanaWalletAdapterWallet(legacy, 'solana:devnet');
    });

    afterEach(() => wallet.destroy());

    function getAccount() {
        const account = wallet.accounts[0];
        if (!account) throw new Error('Missing test account');
        return account;
    }

    it('advertises the feature on both the wallet and account', () => {
        expect(wallet.features[TSPPShieldedKeys]?.version).toBe('1.0.0');
        expect(getAccount().features).toContain(TSPPShieldedKeys);
    });

    it('does not advertise the feature if the adapter lacks any method', () => {
        delete legacy.grantShieldedView;
        const unsupported = new SolanaWalletAdapterWallet(legacy, 'solana:devnet');
        expect(unsupported.features[TSPPShieldedKeys]).toBeUndefined();
        expect(unsupported.accounts[0]?.features).not.toContain(TSPPShieldedKeys);
        unsupported.destroy();
    });

    it('calls the legacy methods with the adapter as this and without the account', async () => {
        const feature = wallet.features[TSPPShieldedKeys];
        const account = getAccount();
        const requests = [decryptRequest()];
        await feature?.getPublicKeys({ account });
        await feature?.getPublicKeys({ account, derivationMessageVersion: 'v0' });
        await feature?.decryptUtxos({ account, requests });
        await feature?.grantView({ account, durationSeconds: 60, derivationMessageVersion: 'v1' });
        expect(legacy.getShieldedPublicKeys).toHaveBeenNthCalledWith(1);
        expect(legacy.getShieldedPublicKeys).toHaveBeenNthCalledWith(2, { derivationMessageVersion: 'v0' });
        expect(legacy.decryptShieldedUtxos).toHaveBeenCalledWith({ requests });
        expect(legacy.grantShieldedView).toHaveBeenCalledWith({
            durationSeconds: 60,
            derivationMessageVersion: 'v1',
        });
        expect((legacy.decryptShieldedUtxos as jest.Mock).mock.contexts[0]).toBe(legacy);
    });

    it('rejects an account not issued by this wallet', async () => {
        const account = getAccount();
        await expect(
            wallet.features[TSPPShieldedKeys]?.getPublicKeys({
                account: {
                    address: account.address,
                    publicKey: account.publicKey,
                    chains: account.chains,
                    features: account.features,
                },
            })
        ).rejects.toThrow(WalletAccountError);
        expect(legacy.getShieldedPublicKeys).not.toHaveBeenCalled();
    });

    it('rejects an unsupported derivationMessageVersion before calling the legacy adapter', async () => {
        await expect(
            wallet.features[TSPPShieldedKeys]?.grantView({
                account: getAccount(),
                durationSeconds: 60,
                derivationMessageVersion: 'v2',
            } as unknown as Parameters<TSPPShieldedKeysFeature[typeof TSPPShieldedKeys]['grantView']>[0])
        ).rejects.toThrow(WalletConfigError);
        expect(legacy.grantShieldedView).not.toHaveBeenCalled();
    });

    it('rejects a saved feature callback after disconnecting', async () => {
        const feature = wallet.features[TSPPShieldedKeys];
        const account = getAccount();
        await legacy.disconnect();
        await expect(feature?.decryptUtxos({ account, requests: [decryptRequest()] })).rejects.toThrow(
            WalletNotConnectedError
        );
        expect(legacy.decryptShieldedUtxos).not.toHaveBeenCalled();
    });

    it('round-trips through StandardWalletAdapter without calling signMessage', async () => {
        // The published wallet-adapter-base types predate this workspace's feature types.
        const adapter = new StandardWalletAdapter({
            wallet: wallet as unknown as WalletAdapterCompatibleStandardWallet,
        });
        await adapter.connect();
        await expect(adapter.getShieldedPublicKeys?.()).resolves.toEqual(publicKeysV1);
        await expect(adapter.decryptShieldedUtxos?.({ requests: [decryptRequest()] })).resolves.toEqual({
            plaintexts: [new Uint8Array(13).fill(9)],
            nullifierSecret,
        });
        await expect(adapter.grantShieldedView?.({ durationSeconds: 60 })).resolves.toEqual({ expiresAt });
        expect(legacy.signMessage).not.toHaveBeenCalled();
        adapter.destroy();
    });
});

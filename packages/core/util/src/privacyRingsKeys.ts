import {
    DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION,
    PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH,
    PrivacyRingsKey,
    type PrivacyRingsKeyDerivationVersion,
    type DecryptRequest,
    type DecryptUtxosInput,
    type DecryptUtxosOutput,
    type GetPublicKeysInput,
    type GetPublicKeysOutput,
    type GrantViewInput,
    type GrantViewOutput,
    type PrivacyRingsKeyFeature,
} from '@solana/wallet-standard-features';
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { addressMatchesPublicKey, copyBytes } from './util.js';

const encoder = new TextEncoder();

/** "\xffsolana offchain" */
const OFFCHAIN_MESSAGE_PREFIX = new Uint8Array([0xff, ...encoder.encode('solana offchain')]);
/** ASCII `"TSPP/derive/v1"` */
const DERIVATION_PAYLOAD = encoder.encode('TSPP/derive/v1');
/** `sha256("TSPP/derive/v1")` */
const APPLICATION_DOMAIN = new Uint8Array([
    0x1d, 0x32, 0xa8, 0x85, 0x33, 0xaf, 0x12, 0xd3, 0x5e, 0x5a, 0xc6, 0xfc, 0xe8, 0x17, 0xa4, 0xcb, 0x81, 0x0b, 0xcc,
    0x41, 0x15, 0x38, 0x6b, 0x14, 0xa7, 0x8e, 0x8b, 0x2e, 0xf0, 0x9d, 0x86, 0x4c,
]);

// Static envelope headers/footers: v1 = prefix || 0x01 || 0x01; v0 = prefix || 0x00 || domain || 0x00 || 0x01
const V1_HEADER = new Uint8Array([...OFFCHAIN_MESSAGE_PREFIX, 0x01, 0x01]);
const V0_HEADER = new Uint8Array([...OFFCHAIN_MESSAGE_PREFIX, 0x00, ...APPLICATION_DOMAIN, 0x00, 0x01]);
/** Payload with its u16 little-endian length (14) in front. */
const V0_PAYLOAD = new Uint8Array([0x0e, 0x00, ...DERIVATION_PAYLOAD]);

const PRIVACY_RINGS_ADDRESS_LENGTH = 99;
const SIGNING_PUBLIC_KEY_LENGTH = 34;
const SIGNING_SCHEME_ED25519 = 0x01;
const SIGNING_SCHEME_PDA = 0x02;
const TAGGED_X25519_PUBLIC_KEY_LENGTH = 33;
const X25519_PUBLIC_KEY_TAG = 0x04;
const SALT_LENGTH = 16;
const MAX_U32 = 0xffffffff;

/**
 * Build the serialized Solana off-chain key derivation message:
 * - `'v1'` (default, 64 bytes, Anza sRFC 38): `prefix(16) || 0x01 || 0x01 || signer(32) || "TSPP/derive/v1"`
 * - `'v0'` (legacy, 99 bytes): `prefix(16) || 0x00 || sha256("TSPP/derive/v1")(32) || 0x00 || 0x01 || signer(32) || 0x0e00 || "TSPP/derive/v1"`
 *
 * Constructed as raw bytes (not a single UTF-8 string) because the leading `0xff` and the
 * 32-byte `signer` public key are binary fields in the Anza sRFC 38 wire envelope; UTF-8
 * encoding them would change the signed bytes and break key derivation compatibility.
 */
export function buildKeyDerivationMessage(
    signerPublicKey: Uint8Array,
    version: PrivacyRingsKeyDerivationVersion = DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION
): Uint8Array {
    const signer = copyBytes(signerPublicKey);
    if (!signer || signer.length !== 32) {
        throw new RangeError('Signer public key must be 32 bytes');
    }
    if (version !== 'v0' && version !== 'v1') {
        throw new RangeError('Privacy Rings key derivation version must be "v0" or "v1"');
    }
    return version === 'v1'
        ? new Uint8Array([...V1_HEADER, ...signer, ...DERIVATION_PAYLOAD])
        : new Uint8Array([...V0_HEADER, ...signer, ...V0_PAYLOAD]);
}

export type GetPrivacyRingsPublicKeysInput = Omit<GetPublicKeysInput, 'account'>;
export type DecryptPrivacyRingsUtxosInput = Omit<DecryptUtxosInput, 'account'>;
export type GrantPrivacyRingsViewInput = Omit<GrantViewInput, 'account'>;

export type PrivacyRingsKeysErrorCode =
    | 'NOT_CONNECTED'
    | 'UNSUPPORTED_FEATURE'
    | 'UNSUPPORTED_ACCOUNT'
    | 'UNSUPPORTED_VERSION'
    | 'INVALID_INPUT'
    | 'WALLET_FAILED'
    | 'INVALID_OUTPUT'
    | 'ACCOUNT_CHANGED';

/** Error thrown by {@link PrivacyRingsKeysClient}. Raw wallet error details are never included. */
export class PrivacyRingsKeysError extends Error {
    readonly code: PrivacyRingsKeysErrorCode;

    constructor(code: PrivacyRingsKeysErrorCode, message: string) {
        super(message);
        this.name = 'PrivacyRingsKeysError';
        this.code = code;
    }
}

export type PrivacyRingsKeysWallet = Pick<Wallet, 'features'> & {
    readonly accounts?: readonly WalletAccount[];
};

export interface PrivacyRingsKeysClientOptions {
    /**
     * Optional callback checked before and after awaiting the wallet.
     * Return the active account (or `null` if disconnected) so the client fails closed
     * if the account switches or disconnects mid-request.
     *
     * Without it the client only checks that the account is still listed in `wallet.accounts`,
     * which holds every authorized account. That catches disconnects and deauthorization, but not
     * a switch between two authorized accounts, so apps with a selected account must pass this.
     */
    readonly getCurrentAccount?: () => WalletAccount | null;
}

/** Validated, framework-agnostic client for a Wallet Standard wallet's `privacyRings:key` feature. */
export interface PrivacyRingsKeysClient {
    readonly supportedVersions: readonly PrivacyRingsKeyDerivationVersion[];
    getPublicKeys(input?: GetPrivacyRingsPublicKeysInput): Promise<GetPublicKeysOutput>;
    decryptUtxos(input: DecryptPrivacyRingsUtxosInput): Promise<DecryptUtxosOutput>;
    grantView(input: GrantPrivacyRingsViewInput): Promise<GrantViewOutput>;
}

interface ResolvedPrivacyRingsKeysFeature {
    readonly feature: PrivacyRingsKeyFeature[typeof PrivacyRingsKey];
    readonly supportedVersions: readonly PrivacyRingsKeyDerivationVersion[];
}

function parseSupportedVersions(raw: unknown): readonly PrivacyRingsKeyDerivationVersion[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const versions: PrivacyRingsKeyDerivationVersion[] = [];
    for (const value of Array.from(raw as unknown[])) {
        if (typeof value !== 'string') return undefined;
        if ((value === 'v0' || value === 'v1') && !versions.includes(value)) {
            versions.push(value);
        }
    }
    return versions.length ? Object.freeze(versions) : undefined;
}

function resolvePrivacyRingsKeysFeature(features: object): ResolvedPrivacyRingsKeysFeature | undefined {
    const feature = (features as Partial<PrivacyRingsKeyFeature>)[PrivacyRingsKey];
    if (
        !feature ||
        typeof feature !== 'object' ||
        feature.version !== '1.0.0' ||
        typeof feature.getPublicKeys !== 'function' ||
        typeof feature.decryptUtxos !== 'function' ||
        typeof feature.grantView !== 'function'
    ) {
        return undefined;
    }
    const supportedVersions = parseSupportedVersions(feature.supportedVersions);
    return supportedVersions ? { feature, supportedVersions } : undefined;
}

/** Copy a byte array with {@link copyBytes}, or return `undefined` if it is not a `Uint8Array` of the expected length. */
function copyOwnedBytes(value: unknown, length?: number): Uint8Array | undefined {
    const copy = copyBytes(value);
    return copy && (length === undefined || copy.length === length) ? copy : undefined;
}

function copyTaggedPublicKey(value: unknown): Uint8Array | undefined {
    const copy = copyOwnedBytes(value, TAGGED_X25519_PUBLIC_KEY_LENGTH);
    return copy && copy[0] === X25519_PUBLIC_KEY_TAG ? copy : undefined;
}

function isU32(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_U32;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseVersion(version: unknown): PrivacyRingsKeyDerivationVersion | undefined {
    if (version === undefined) return undefined;
    if (version === 'v0' || version === 'v1') return version;
    throw new PrivacyRingsKeysError('INVALID_INPUT', 'Privacy Rings key derivation version must be "v0" or "v1"');
}

function parseGrantViewDuration(durationSeconds: unknown): number {
    if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds < 1) {
        throw new PrivacyRingsKeysError('INVALID_INPUT', 'Privacy Rings view grant duration must be at least 1 second');
    }
    return durationSeconds;
}

function parseDecryptRequests(requests: unknown): DecryptRequest[] {
    if (!Array.isArray(requests)) {
        throw new PrivacyRingsKeysError('INVALID_INPUT', 'Decrypt requests must be an array');
    }
    return Array.from(requests as unknown[], (request) => {
        if (!isRecord(request)) throw new PrivacyRingsKeysError('INVALID_INPUT', 'Malformed decrypt request');
        const ciphertext = copyOwnedBytes(request.ciphertext);
        const viewingPublicKey = copyTaggedPublicKey(request.viewingPublicKey);
        const txViewingPublicKey = copyTaggedPublicKey(request.txViewingPublicKey);
        const salt = copyOwnedBytes(request.salt, SALT_LENGTH);
        const slotIndex = request.slotIndex;
        if (!ciphertext || !viewingPublicKey || !txViewingPublicKey || !salt || !isU32(slotIndex)) {
            throw new PrivacyRingsKeysError('INVALID_INPUT', 'Malformed decrypt request');
        }
        return { ciphertext, viewingPublicKey, txViewingPublicKey, salt, slotIndex };
    });
}

function checkPublicKeysOutput(
    expectedVersion: PrivacyRingsKeyDerivationVersion,
    expectedAddress: string,
    output: unknown
): GetPublicKeysOutput {
    const o = isRecord(output) ? output : null;
    const privacyRingsAddress = copyOwnedBytes(o?.privacyRingsAddress, PRIVACY_RINGS_ADDRESS_LENGTH);
    const viewingKeyOffset = PRIVACY_RINGS_ADDRESS_LENGTH - TAGGED_X25519_PUBLIC_KEY_LENGTH;
    if (
        !privacyRingsAddress ||
        (privacyRingsAddress[0] !== SIGNING_SCHEME_ED25519 && privacyRingsAddress[0] !== SIGNING_SCHEME_PDA) ||
        privacyRingsAddress[SIGNING_PUBLIC_KEY_LENGTH - 1] !== 0x00 ||
        !addressMatchesPublicKey(expectedAddress, privacyRingsAddress.subarray(1, 33)) ||
        privacyRingsAddress[viewingKeyOffset] !== X25519_PUBLIC_KEY_TAG ||
        o?.version !== expectedVersion
    ) {
        throw new PrivacyRingsKeysError('INVALID_OUTPUT', 'Wallet returned invalid Privacy Rings public keys');
    }
    return { privacyRingsAddress, version: expectedVersion };
}

function checkDecryptUtxosOutput(requests: readonly DecryptRequest[], output: unknown): DecryptUtxosOutput {
    const o = isRecord(output) ? output : null;
    const rawPlaintexts = o?.plaintexts;
    const nullifierSecret = copyOwnedBytes(o?.nullifierSecret, PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH);
    if (!nullifierSecret || !Array.isArray(rawPlaintexts) || rawPlaintexts.length !== requests.length) {
        throw new PrivacyRingsKeysError('INVALID_OUTPUT', 'Wallet returned invalid decrypted UTXOs');
    }
    const plaintexts = requests.map((request, i) => {
        const item = (rawPlaintexts as unknown[])[i];
        if (item === undefined) return undefined;
        const copy = copyOwnedBytes(item, request.ciphertext.length);
        if (!copy) throw new PrivacyRingsKeysError('INVALID_OUTPUT', 'Wallet returned invalid decrypted UTXOs');
        return copy;
    });
    return { plaintexts, nullifierSecret };
}

function checkGrantViewOutput(output: unknown): GrantViewOutput {
    const expiresAt = isRecord(output) ? output.expiresAt : undefined;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
        throw new PrivacyRingsKeysError('INVALID_OUTPUT', 'Wallet returned an invalid Privacy Rings view grant');
    }
    return { expiresAt };
}

function assertActiveAccount(
    wallet: PrivacyRingsKeysWallet,
    account: WalletAccount,
    options: PrivacyRingsKeysClientOptions | undefined
): WalletAccount {
    if (options?.getCurrentAccount) {
        const current = options.getCurrentAccount();
        if (!current) {
            throw new PrivacyRingsKeysError('NOT_CONNECTED', 'Wallet is not connected');
        }
        // Wallets may replace account objects on any change, so compare addresses.
        if (current.address !== account.address) {
            throw new PrivacyRingsKeysError('ACCOUNT_CHANGED', 'Wallet account is no longer the active account');
        }
        return current;
    }
    if (Array.isArray(wallet.accounts)) {
        if (wallet.accounts.length === 0) {
            throw new PrivacyRingsKeysError('NOT_CONNECTED', 'Wallet is not connected');
        }
        const match = wallet.accounts.find((entry) => entry.address === account.address);
        if (!match) {
            throw new PrivacyRingsKeysError('ACCOUNT_CHANGED', 'Wallet account is no longer authorized');
        }
        return match;
    }
    return account;
}

/**
 * Run `fn`, replacing anything it throws other than a {@link PrivacyRingsKeysError} with a fixed one.
 * Wallet and caller objects can throw from getters or proxies, and those errors can contain private data.
 */
function scrub<T>(code: PrivacyRingsKeysErrorCode, message: string, fn: () => T): T {
    try {
        return fn();
    } catch (cause) {
        if (cause instanceof PrivacyRingsKeysError) throw cause;
        throw new PrivacyRingsKeysError(code, message);
    }
}

const WALLET_FAILED_MESSAGE = 'Wallet denied or failed the Privacy Rings keys request';

async function invoke<P extends { readonly version: PrivacyRingsKeyDerivationVersion | undefined }, T>(
    wallet: PrivacyRingsKeysWallet,
    account: WalletAccount,
    options: PrivacyRingsKeysClientOptions | undefined,
    parseInput: () => P,
    call: (
        feature: PrivacyRingsKeyFeature[typeof PrivacyRingsKey],
        activeAccount: WalletAccount,
        parsed: P
    ) => Promise<unknown>,
    checkOutput: (output: unknown, parsed: P, activeAccount: WalletAccount) => T
): Promise<T> {
    const { activeAccount, feature, supportedVersions } = scrub('WALLET_FAILED', WALLET_FAILED_MESSAGE, () => {
        const activeAccount = assertActiveAccount(wallet, account, options);
        const resolved = resolvePrivacyRingsKeysFeature(wallet.features);
        if (!resolved) {
            throw new PrivacyRingsKeysError(
                'UNSUPPORTED_FEATURE',
                'Wallet does not support privacyRings:key version 1.0.0'
            );
        }
        if (!activeAccount.features.includes(PrivacyRingsKey)) {
            throw new PrivacyRingsKeysError('UNSUPPORTED_ACCOUNT', 'Account does not support Privacy Rings keys');
        }
        return { activeAccount, ...resolved };
    });
    // The wallet and the output check use this copy, never the caller's objects.
    const parsed = scrub('INVALID_INPUT', 'Malformed Privacy Rings keys input', parseInput);
    const effectiveVersion = parsed.version ?? DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION;
    if (!supportedVersions.includes(effectiveVersion)) {
        throw new PrivacyRingsKeysError(
            'UNSUPPORTED_VERSION',
            `Wallet does not support Privacy Rings key derivation version "${effectiveVersion}"`
        );
    }

    let output: unknown;
    try {
        output = await call(feature, activeAccount, parsed);
    } catch {
        throw new PrivacyRingsKeysError('WALLET_FAILED', WALLET_FAILED_MESSAGE);
    }
    scrub('WALLET_FAILED', WALLET_FAILED_MESSAGE, () => assertActiveAccount(wallet, account, options));
    return scrub('INVALID_OUTPUT', 'Wallet returned an invalid Privacy Rings keys response', () =>
        checkOutput(output, parsed, activeAccount)
    );
}

/**
 * Return the validated Privacy Rings key versions advertised by a Wallet Standard wallet
 * (and supported by `account`, when provided), or `undefined` if unsupported.
 */
export function getPrivacyRingsKeysSupportedVersions(
    wallet: PrivacyRingsKeysWallet,
    account?: WalletAccount
): readonly PrivacyRingsKeyDerivationVersion[] | undefined {
    try {
        const resolved = resolvePrivacyRingsKeysFeature(wallet.features);
        if (!resolved) return undefined;
        if (account && !account.features.includes(PrivacyRingsKey)) return undefined;
        return resolved.supportedVersions;
    } catch {
        // A wallet whose feature objects throw is treated as unsupported.
        return undefined;
    }
}

/**
 * Create a validated, framework-agnostic {@link PrivacyRingsKeysClient} for a Wallet Standard
 * wallet and account, or return `undefined` if either does not support `privacyRings:key` v1.0.0.
 */
export function getPrivacyRingsKeysClient(
    wallet: PrivacyRingsKeysWallet,
    account: WalletAccount,
    options?: PrivacyRingsKeysClientOptions
): PrivacyRingsKeysClient | undefined {
    const supportedVersions = getPrivacyRingsKeysSupportedVersions(wallet, account);
    if (!supportedVersions) return undefined;

    return {
        supportedVersions,
        getPublicKeys(input?: GetPrivacyRingsPublicKeysInput): Promise<GetPublicKeysOutput> {
            return invoke(
                wallet,
                account,
                options,
                () => {
                    if (input !== undefined && !isRecord(input)) {
                        throw new PrivacyRingsKeysError('INVALID_INPUT', 'Malformed getPublicKeys input');
                    }
                    return { version: parseVersion(input?.version) };
                },
                (feature, activeAccount, { version }) =>
                    feature.getPublicKeys({ account: activeAccount, ...(version && { version }) }),
                (output, { version }, activeAccount) =>
                    checkPublicKeysOutput(
                        version ?? DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION,
                        activeAccount.address,
                        output
                    )
            );
        },
        decryptUtxos(input: DecryptPrivacyRingsUtxosInput): Promise<DecryptUtxosOutput> {
            return invoke(
                wallet,
                account,
                options,
                () => {
                    if (!isRecord(input)) {
                        throw new PrivacyRingsKeysError('INVALID_INPUT', 'Malformed decryptUtxos input');
                    }
                    return {
                        requests: parseDecryptRequests(input.requests),
                        version: parseVersion(input.version),
                    };
                },
                (feature, activeAccount, { requests, version }) =>
                    feature.decryptUtxos({ account: activeAccount, requests, ...(version && { version }) }),
                (output, { requests }) => checkDecryptUtxosOutput(requests, output)
            );
        },
        grantView(input: GrantPrivacyRingsViewInput): Promise<GrantViewOutput> {
            return invoke(
                wallet,
                account,
                options,
                () => {
                    if (!isRecord(input)) {
                        throw new PrivacyRingsKeysError('INVALID_INPUT', 'Malformed grantView input');
                    }
                    return {
                        durationSeconds: parseGrantViewDuration(input.durationSeconds),
                        version: parseVersion(input.version),
                    };
                },
                (feature, activeAccount, { durationSeconds, version }) =>
                    feature.grantView({ account: activeAccount, durationSeconds, ...(version && { version }) }),
                checkGrantViewOutput
            );
        },
    };
}

import * as WalletAdapterBase from '@solana/wallet-adapter-base';
import {
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    TSPPShieldedKeys,
    type ShieldedKeysVersion,
    type TSPPDecryptRequest,
    type TSPPDecryptUtxosInput,
    type TSPPDecryptUtxosOutput,
    type TSPPGetPublicKeysInput,
    type TSPPGetPublicKeysOutput,
    type TSPPGrantViewInput,
    type TSPPGrantViewOutput,
    type TSPPShieldedKeysFeature,
} from '@solana/wallet-standard-features';

const { WalletConfigError, WalletError } = WalletAdapterBase;

export type GetShieldedPublicKeysInput = Omit<TSPPGetPublicKeysInput, 'account'>;
export type DecryptShieldedUtxosInput = Omit<TSPPDecryptUtxosInput, 'account'>;
export type GrantShieldedViewInput = Omit<TSPPGrantViewInput, 'account'>;

type WalletErrorConstructor = new (message?: string, error?: unknown) => WalletAdapterBase.WalletError;

class FallbackWalletShieldedKeysError extends WalletError {
    name = 'WalletShieldedKeysError';
}

/**
 * The wallet denied or failed a shielded keys request. Wallet error details are dropped.
 * Uses `@solana/wallet-adapter-base`'s `WalletShieldedKeysError` when present so `instanceof` works across packages.
 */
export const WalletShieldedKeysError: WalletErrorConstructor =
    (WalletAdapterBase as { WalletShieldedKeysError?: WalletErrorConstructor }).WalletShieldedKeysError ??
    FallbackWalletShieldedKeysError;
export type WalletShieldedKeysError = WalletAdapterBase.WalletError;

const SHIELDED_ADDRESS_LENGTH = 99;
const SIGNING_PUBLIC_KEY_LENGTH = 34;
const SIGNING_SCHEME_ED25519 = 0x01;
const SIGNING_SCHEME_PDA = 0x02;
const TAGGED_X25519_PUBLIC_KEY_LENGTH = 33;
const X25519_PUBLIC_KEY_TAG = 0x04;
const SALT_LENGTH = 16;
const MAX_U32 = 0xffffffff;

export interface ResolvedShieldedKeysFeature {
    readonly feature: TSPPShieldedKeysFeature[typeof TSPPShieldedKeys];
    readonly supportedVersions: readonly ShieldedKeysVersion[];
}

/** Copy and deduplicate known shielded keys versions from a wallet's `supportedVersions` list. */
export function parseSupportedShieldedKeysVersions(raw: unknown): readonly ShieldedKeysVersion[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const versions: ShieldedKeysVersion[] = [];
    for (const value of Array.from(raw as unknown[])) {
        if (typeof value !== 'string') return undefined;
        if ((value === 'v0' || value === 'v1') && !versions.includes(value)) {
            versions.push(value);
        }
    }
    return versions.length ? Object.freeze(versions) : undefined;
}

/** Return the wallet's `tspp:shieldedKeys` feature and validated versions if version 1.0.0 with all methods. */
export function getShieldedKeysFeature(features: object): ResolvedShieldedKeysFeature | undefined {
    const feature = (features as Partial<TSPPShieldedKeysFeature>)[TSPPShieldedKeys];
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
    const supportedVersions = parseSupportedShieldedKeysVersions(feature.supportedVersions);
    return supportedVersions ? { feature, supportedVersions } : undefined;
}

function isUint8Array(value: unknown): value is Uint8Array {
    return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
}

/**
 * Copy a byte array into an owned `Uint8Array`, or return `undefined` if not a `Uint8Array`
 * of the expected length. `slice()` on a `Buffer` would share memory.
 */
function copyBytes(value: unknown, length?: number): Uint8Array | undefined {
    if (!isUint8Array(value)) return undefined;
    const copy = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
    return length === undefined || copy.length === length ? copy : undefined;
}

function copyTaggedPublicKey(value: unknown): Uint8Array | undefined {
    const copy = copyBytes(value, TAGGED_X25519_PUBLIC_KEY_LENGTH);
    return copy && copy[0] === X25519_PUBLIC_KEY_TAG ? copy : undefined;
}

function isU32(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_U32;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate an optional shielded keys version, rejecting unknown values. */
export function parseShieldedKeysVersion(version: unknown): ShieldedKeysVersion | undefined {
    if (version === undefined) return undefined;
    if (version === 'v0' || version === 'v1') return version;
    throw new WalletConfigError('Shielded keys version must be "v0" or "v1"');
}

/** Validate a view grant duration in seconds. Wallets clamp values above the 30-minute maximum. */
export function parseGrantViewDuration(durationSeconds: unknown): number {
    if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds < 1) {
        throw new WalletConfigError('Shielded view grant duration must be at least 1 second');
    }
    return durationSeconds;
}

/**
 * Validate a decrypt batch and return owned copies. Each field is read once so the wallet
 * receives exactly what was checked.
 */
export function parseDecryptRequests(requests: unknown): TSPPDecryptRequest[] {
    if (!Array.isArray(requests)) throw new WalletConfigError('Decrypt requests must be an array');
    return Array.from(requests as unknown[], (request) => {
        if (!isRecord(request)) throw new WalletConfigError('Malformed decrypt request');
        const ciphertext = copyBytes(request.ciphertext);
        const viewingPublicKey = copyTaggedPublicKey(request.viewingPublicKey);
        const txViewingPublicKey = copyTaggedPublicKey(request.txViewingPublicKey);
        const salt = copyBytes(request.salt, SALT_LENGTH);
        const slotIndex = request.slotIndex;
        if (!ciphertext || !viewingPublicKey || !txViewingPublicKey || !salt || !isU32(slotIndex)) {
            throw new WalletConfigError('Malformed decrypt request');
        }
        return { ciphertext, viewingPublicKey, txViewingPublicKey, salt, slotIndex };
    });
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

/**
 * Validate the wallet's public keys and return a copy. Rejects missing/mismatched
 * `version` and addresses whose signer key does not match the connected account.
 */
export function checkPublicKeysOutput(
    expectedVersion: ShieldedKeysVersion,
    expectedSignerPublicKey: Uint8Array,
    output: unknown
): TSPPGetPublicKeysOutput {
    const o = isRecord(output) ? output : null;
    const shieldedAddress = copyBytes(o?.shieldedAddress, SHIELDED_ADDRESS_LENGTH);
    const viewingKeyOffset = SHIELDED_ADDRESS_LENGTH - TAGGED_X25519_PUBLIC_KEY_LENGTH;
    if (
        !shieldedAddress ||
        (shieldedAddress[0] !== SIGNING_SCHEME_ED25519 && shieldedAddress[0] !== SIGNING_SCHEME_PDA) ||
        shieldedAddress[SIGNING_PUBLIC_KEY_LENGTH - 1] !== 0x00 ||
        !bytesEqual(shieldedAddress.subarray(1, 33), expectedSignerPublicKey) ||
        shieldedAddress[viewingKeyOffset] !== X25519_PUBLIC_KEY_TAG ||
        o?.version !== expectedVersion
    ) {
        throw new WalletShieldedKeysError('Wallet returned invalid shielded public keys');
    }
    return { shieldedAddress, version: expectedVersion };
}

/**
 * Validate the wallet's decrypted UTXOs and 31-byte nullifier secret and return copies.
 * Failed per-item decrypts are preserved as `undefined`.
 */
export function checkDecryptUtxosOutput(
    requests: readonly TSPPDecryptRequest[],
    output: unknown
): TSPPDecryptUtxosOutput {
    const o = isRecord(output) ? output : null;
    const rawPlaintexts = o?.plaintexts;
    const nullifierSecret = copyBytes(o?.nullifierSecret, SHIELDED_NULLIFIER_SECRET_LENGTH);
    if (!nullifierSecret || !Array.isArray(rawPlaintexts) || rawPlaintexts.length !== requests.length) {
        throw new WalletShieldedKeysError('Wallet returned invalid decrypted UTXOs');
    }
    const plaintexts = requests.map((request, i) => {
        const item = (rawPlaintexts as unknown[])[i];
        if (item === undefined) return undefined;
        const copy = copyBytes(item, request.ciphertext.length);
        if (!copy) throw new WalletShieldedKeysError('Wallet returned invalid decrypted UTXOs');
        return copy;
    });
    return { plaintexts, nullifierSecret };
}

/** Validate the wallet's view grant output and return a copy. */
export function checkGrantViewOutput(output: unknown): TSPPGrantViewOutput {
    const expiresAt = isRecord(output) ? output.expiresAt : undefined;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
        throw new WalletShieldedKeysError('Wallet returned an invalid shielded view grant');
    }
    return { expiresAt };
}

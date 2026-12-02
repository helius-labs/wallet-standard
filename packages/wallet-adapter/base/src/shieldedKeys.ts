import * as WalletAdapterBase from '@solana/wallet-adapter-base';
import {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_ADDRESS_LENGTH,
    SHIELDED_KEYS_PROTOCOL,
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    TAGGED_X25519_PUBLIC_KEY_LENGTH,
    TSPPShieldedKeys,
    X25519_PUBLIC_KEY_TAG,
    type ShieldedDerivationMessageVersion,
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

export {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_ADDRESS_LENGTH,
    SHIELDED_KEYS_PROTOCOL,
    SHIELDED_NULLIFIER_SECRET_LENGTH,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    TAGGED_X25519_PUBLIC_KEY_LENGTH,
    X25519_PUBLIC_KEY_TAG,
};

/** Input of `getShieldedPublicKeys` on an adapter. The adapter supplies the account. */
export type GetShieldedPublicKeysInput = Omit<TSPPGetPublicKeysInput, 'account'>;

/** Output of `getShieldedPublicKeys` on an adapter. */
export type GetShieldedPublicKeysOutput = TSPPGetPublicKeysOutput;

/** `getShieldedPublicKeys` on an adapter. */
export type GetShieldedPublicKeysMethod = (input?: GetShieldedPublicKeysInput) => Promise<GetShieldedPublicKeysOutput>;

/** Input of `decryptShieldedUtxos` on an adapter. The adapter supplies the account. */
export type DecryptShieldedUtxosInput = Omit<TSPPDecryptUtxosInput, 'account'>;

/** Output of `decryptShieldedUtxos` on an adapter. */
export type DecryptShieldedUtxosOutput = TSPPDecryptUtxosOutput;

/** `decryptShieldedUtxos` on an adapter. */
export type DecryptShieldedUtxosMethod = (input: DecryptShieldedUtxosInput) => Promise<DecryptShieldedUtxosOutput>;

/** Input of `grantShieldedView` on an adapter. The adapter supplies the account. */
export type GrantShieldedViewInput = Omit<TSPPGrantViewInput, 'account'>;

/** Output of `grantShieldedView` on an adapter. */
export type GrantShieldedViewOutput = TSPPGrantViewOutput;

/** `grantShieldedView` on an adapter. */
export type GrantShieldedViewMethod = (input: GrantShieldedViewInput) => Promise<GrantShieldedViewOutput>;

type WalletErrorConstructor = new (message?: string, error?: unknown) => WalletAdapterBase.WalletError;

class FallbackWalletShieldedKeysError extends WalletError {
    name = 'WalletShieldedKeysError';
}

/**
 * The wallet denied or failed a shielded keys request. Wallet error details are dropped.
 * Uses `WalletShieldedKeysError` from `@solana/wallet-adapter-base` when present so `instanceof`
 * checks work across packages.
 */
export const WalletShieldedKeysError: WalletErrorConstructor =
    (WalletAdapterBase as { WalletShieldedKeysError?: WalletErrorConstructor }).WalletShieldedKeysError ??
    FallbackWalletShieldedKeysError;
export type WalletShieldedKeysError = WalletAdapterBase.WalletError;

const SALT_LENGTH = 16;
const MAX_U32 = 0xffffffff;

/** Return the wallet's `tspp:shieldedKeys` feature if it has version 1.0.0 and all methods. */
export function getShieldedKeysFeature(features: object): TSPPShieldedKeysFeature[typeof TSPPShieldedKeys] | undefined {
    const feature = (features as Partial<TSPPShieldedKeysFeature>)[TSPPShieldedKeys];
    return feature &&
        typeof feature === 'object' &&
        feature.version === '1.0.0' &&
        typeof feature.getPublicKeys === 'function' &&
        typeof feature.decryptUtxos === 'function' &&
        typeof feature.grantView === 'function'
        ? feature
        : undefined;
}

/** Check for a `Uint8Array`, including a `Buffer` or an array from another realm. */
export function isUint8Array(value: unknown): value is Uint8Array {
    return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
}

/**
 * Copy a byte array into a new `Uint8Array` that the adapter owns, or return
 * `undefined` if the value is not a `Uint8Array` of the expected length. The copy
 * cannot change after validation, and `slice()` on a `Buffer` would share memory.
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

/** Validate an optional derivation message version, rejecting unknown values. */
export function parseDerivationMessageVersion(version: unknown): ShieldedDerivationMessageVersion | undefined {
    if (version === undefined) return undefined;
    if (version === 'v0' || version === 'v1') return version;
    throw new WalletConfigError('Shielded derivation message version must be "v0" or "v1"');
}

/** Validate a view grant duration in seconds. The wallet clamps values above the 30-minute maximum. */
export function parseGrantViewDuration(durationSeconds: unknown): number {
    if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds < 1) {
        throw new WalletConfigError('Shielded view grant duration must be at least 1 second');
    }
    return durationSeconds;
}

/**
 * Validate a decrypt batch and return a copy built from plain objects and new byte
 * arrays. Each field is read once, so the wallet receives exactly what was checked.
 */
export function parseDecryptRequests(requests: unknown): TSPPDecryptRequest[] {
    if (!Array.isArray(requests)) throw new WalletConfigError('Decrypt requests must be an array');
    return Array.from(requests as unknown[], (request) => {
        if (!request || typeof request !== 'object') throw new WalletConfigError('Malformed decrypt request');
        const r = request as Partial<Record<keyof TSPPDecryptRequest, unknown>>;
        const ciphertext = copyBytes(r.ciphertext);
        const viewingPublicKey = copyTaggedPublicKey(r.viewingPublicKey);
        const txViewingPublicKey = copyTaggedPublicKey(r.txViewingPublicKey);
        const salt = copyBytes(r.salt, SALT_LENGTH);
        const slotIndex = r.slotIndex;
        const label = r.label;
        if (
            !ciphertext ||
            !viewingPublicKey ||
            !txViewingPublicKey ||
            !salt ||
            !isU32(slotIndex) ||
            (label !== 'transfer' && label !== 'ringDeposit') ||
            (label === 'ringDeposit' && slotIndex !== 0)
        ) {
            throw new WalletConfigError('Malformed decrypt request');
        }
        return { ciphertext, viewingPublicKey, txViewingPublicKey, salt, slotIndex, label };
    });
}

/**
 * Validate the wallet's public keys and return a copy. The embedded viewing key
 * must carry the X25519 tag and `derivationMessageVersion` must match the requested
 * (or default) version so a wallet cannot silently fall back.
 */
export function checkPublicKeysOutput(
    expectedVersion: ShieldedDerivationMessageVersion,
    output: unknown
): TSPPGetPublicKeysOutput {
    const o = output as Partial<Record<keyof TSPPGetPublicKeysOutput, unknown>> | null;
    const shieldedAddress = copyBytes(o?.shieldedAddress, SHIELDED_ADDRESS_LENGTH);
    const viewingKeyOffset = SHIELDED_ADDRESS_LENGTH - TAGGED_X25519_PUBLIC_KEY_LENGTH;
    const derivationMessageVersion = o?.derivationMessageVersion;
    if (
        !shieldedAddress ||
        shieldedAddress[viewingKeyOffset] !== X25519_PUBLIC_KEY_TAG ||
        derivationMessageVersion !== expectedVersion
    ) {
        throw new WalletShieldedKeysError('Wallet returned invalid shielded public keys');
    }
    return { shieldedAddress, derivationMessageVersion: expectedVersion };
}

/** Validate the wallet's decrypted UTXOs and 31-byte nullifier secret and return copies. */
export function checkDecryptUtxosOutput(
    requests: readonly TSPPDecryptRequest[],
    output: unknown
): TSPPDecryptUtxosOutput {
    const o = output as Partial<Record<keyof TSPPDecryptUtxosOutput, unknown>> | null;
    const plaintexts = o?.plaintexts;
    const copies =
        Array.isArray(plaintexts) && plaintexts.length === requests.length
            ? requests.map((request, i) => copyBytes((plaintexts as unknown[])[i], request.ciphertext.length))
            : [];
    const nullifierSecret = copyBytes(o?.nullifierSecret, SHIELDED_NULLIFIER_SECRET_LENGTH);
    if (
        !nullifierSecret ||
        copies.length !== requests.length ||
        !copies.every((copy): copy is Uint8Array => copy !== undefined)
    ) {
        throw new WalletShieldedKeysError('Wallet returned invalid decrypted UTXOs');
    }
    return { plaintexts: copies, nullifierSecret };
}

/** Validate the wallet's view grant output and return a copy. */
export function checkGrantViewOutput(output: unknown): TSPPGrantViewOutput {
    const expiresAt = (output as Partial<Record<keyof TSPPGrantViewOutput, unknown>> | null)?.expiresAt;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
        throw new WalletShieldedKeysError('Wallet returned an invalid shielded view grant');
    }
    return { expiresAt };
}

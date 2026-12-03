import type { WalletAccount } from '@wallet-standard/base';

/** Name of the feature. */
export const PrivacyRingsKey = 'privacyRings:key';

/**
 * The wallet holds the account's Solana Privacy Rings viewing key and answers read requests with it.
 * `decryptUtxos` returns decrypted plaintexts and the account's 31-byte nullifier secret,
 * and skips the user prompt while an unexpired view grant covers the origin and account.
 */
export type PrivacyRingsKeyFeature = {
    /** Name of the feature. */
    readonly [PrivacyRingsKey]: {
        /** Version of the feature API. */
        readonly version: PrivacyRingsKeyVersion;

        /**
         * Privacy Rings key derivation versions this wallet supports (e.g. `['v1']` or `['v1', 'v0']`).
         * Wallets must fail closed when asked for a version not in this list.
         */
        readonly supportedVersions: readonly PrivacyRingsKeyDerivationVersion[];

        /** Return the account's Privacy Rings address and key version. */
        readonly getPublicKeys: GetPublicKeysMethod;

        /** Decrypt output ciphertexts with the account's viewing key and return the nullifier secret. */
        readonly decryptUtxos: DecryptUtxosMethod;

        /**
         * Approve `decryptUtxos` for this origin and account until `expiresAt`.
         * A live grant is returned unchanged and is not extended.
         */
        readonly grantView: GrantViewMethod;
    };
};

/** Version of the feature. */
export type PrivacyRingsKeyVersion = '1.0.0';

/**
 * Privacy Rings key derivation version:
 * - `'v1'`: 64-byte Solana off-chain v1 message (Anza sRFC 38, default).
 * - `'v0'`: 99-byte Solana off-chain v0 message (legacy).
 *
 * `'v0'` and `'v1'` produce distinct Privacy Rings identities (`nullifier_pk` and `viewing_sk`).
 * Wallets must fail closed when asked for an unsupported version and never silently fall back.
 */
export type PrivacyRingsKeyDerivationVersion = 'v0' | 'v1';

/** Default Privacy Rings key version used when omitted. */
export const DEFAULT_PRIVACY_RINGS_KEY_DERIVATION_VERSION: PrivacyRingsKeyDerivationVersion = 'v1';

/** Byte length of the account nullifier secret returned by `decryptUtxos`. */
export const PRIVACY_RINGS_NULLIFIER_SECRET_LENGTH = 31;

/** Longest view grant a wallet may issue, in seconds. Wallets clamp longer requests. */
export const PRIVACY_RINGS_VIEW_GRANT_MAX_SECONDS = 30 * 60;

/** Returns the account's public Privacy Rings address. */
export type GetPublicKeysMethod = (input: GetPublicKeysInput) => Promise<GetPublicKeysOutput>;

/** Input for returning the account's public Privacy Rings address. */
export interface GetPublicKeysInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /** Privacy Rings key version. Defaults to `'v1'` when omitted. */
    readonly version?: PrivacyRingsKeyDerivationVersion;
}

/** Output of returning the account's public Privacy Rings address. */
export interface GetPublicKeysOutput {
    /** 99-byte Privacy Rings address: signer address, nullifier public key, viewing public key. */
    readonly privacyRingsAddress: Uint8Array;

    /** Privacy Rings key version used to derive these keys. */
    readonly version: PrivacyRingsKeyDerivationVersion;
}

/** One ciphertext to decrypt. */
export interface DecryptRequest {
    /** Output ciphertext. */
    readonly ciphertext: Uint8Array;

    /** 33-byte tagged viewing public key of the held key to decrypt with. */
    readonly viewingPublicKey: Uint8Array;

    /** 33-byte tagged transaction viewing public key. */
    readonly txViewingPublicKey: Uint8Array;

    /** 16-byte transaction salt. */
    readonly salt: Uint8Array;

    /** Output slot index, a u32. */
    readonly slotIndex: number;
}

/** Decrypts UTXO ciphertexts and returns the account's nullifier secret. */
export type DecryptUtxosMethod = (input: DecryptUtxosInput) => Promise<DecryptUtxosOutput>;

/** Input for decrypting UTXO ciphertexts. */
export interface DecryptUtxosInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /** Ciphertexts to decrypt. Entries that cannot be decrypted return `undefined` at the corresponding index. */
    readonly requests: readonly DecryptRequest[];

    /** Privacy Rings key version. Defaults to `'v1'` when omitted. */
    readonly version?: PrivacyRingsKeyDerivationVersion;
}

/** Output of decrypting UTXO ciphertexts. */
export interface DecryptUtxosOutput {
    /**
     * Raw cipher output, one per request in request order (each as long as its ciphertext),
     * or `undefined` when that request could not be decrypted.
     * Unauthenticated: the caller must verify the decoded commitment.
     */
    readonly plaintexts: readonly (Uint8Array | undefined)[];

    /**
     * The account's 31-byte nullifier secret. The app uses it with the SDK to compute
     * nullifiers and merge outputs. A fresh copy on every successful response.
     */
    readonly nullifierSecret: Uint8Array;
}

/** Approves `decryptUtxos` for this origin and account until `expiresAt`. */
export type GrantViewMethod = (input: GrantViewInput) => Promise<GrantViewOutput>;

/** Input for requesting a Privacy Rings view grant. */
export interface GrantViewInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /**
     * Requested lifetime in seconds. The wallet clamps this to
     * `1..PRIVACY_RINGS_VIEW_GRANT_MAX_SECONDS` and sets the expiry from its own clock.
     */
    readonly durationSeconds: number;

    /** Privacy Rings key version. Defaults to `'v1'` when omitted. */
    readonly version?: PrivacyRingsKeyDerivationVersion;
}

/** Output of requesting a Privacy Rings view grant. */
export interface GrantViewOutput {
    /** Unix milliseconds on the wallet clock when the grant expires. */
    readonly expiresAt: number;
}

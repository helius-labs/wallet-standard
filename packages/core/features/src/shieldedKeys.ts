import type { WalletAccount } from '@wallet-standard/base';

/** Name of the feature. */
export const TSPPShieldedKeys = 'tspp:shieldedKeys';

/**
 * The wallet holds the account's TSPP viewing key and answers read requests with it.
 * `decryptUtxos` returns decrypted plaintexts and the account's 31-byte nullifier secret,
 * and skips the user prompt while an unexpired view grant covers the origin and account.
 */
export type TSPPShieldedKeysFeature = {
    /** Name of the feature. */
    readonly [TSPPShieldedKeys]: {
        /** Version of the feature API. */
        readonly version: TSPPShieldedKeysVersion;

        /**
         * Shielded key derivation versions this wallet supports (e.g. `['v1']` or `['v1', 'v0']`).
         * Wallets must fail closed when asked for a version not in this list.
         */
        readonly supportedVersions: readonly ShieldedKeysVersion[];

        /** Return the account's shielded address and key version. */
        readonly getPublicKeys: TSPPGetPublicKeysMethod;

        /** Decrypt output ciphertexts with the account's viewing key and return the nullifier secret. */
        readonly decryptUtxos: TSPPDecryptUtxosMethod;

        /**
         * Approve `decryptUtxos` for this origin and account until `expiresAt`.
         * A live grant is returned unchanged and is not extended.
         */
        readonly grantView: TSPPGrantViewMethod;
    };
};

/** Version of the feature. */
export type TSPPShieldedKeysVersion = '1.0.0';

/**
 * Shielded key derivation version:
 * - `'v1'`: 64-byte Solana off-chain v1 message (Anza sRFC 38, default).
 * - `'v0'`: 99-byte Solana off-chain v0 message (legacy).
 *
 * `'v0'` and `'v1'` produce distinct shielded identities (`nullifier_pk` and `viewing_sk`).
 * Wallets must fail closed when asked for an unsupported version and never silently fall back.
 */
export type ShieldedKeysVersion = 'v0' | 'v1';

/** Default shielded key version used when omitted. */
export const DEFAULT_SHIELDED_KEYS_VERSION: ShieldedKeysVersion = 'v1';

/** Byte length of the account nullifier secret returned by `decryptUtxos`. */
export const SHIELDED_NULLIFIER_SECRET_LENGTH = 31;

/** Longest view grant a wallet may issue, in seconds. Wallets clamp longer requests. */
export const SHIELDED_VIEW_GRANT_MAX_SECONDS = 30 * 60;

/** Returns the account's public shielded address. */
export type TSPPGetPublicKeysMethod = (input: TSPPGetPublicKeysInput) => Promise<TSPPGetPublicKeysOutput>;

/** Input for returning the account's public shielded address. */
export interface TSPPGetPublicKeysInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /** Shielded key version. Defaults to `'v1'` when omitted. */
    readonly version?: ShieldedKeysVersion;
}

/** Output of returning the account's public shielded address. */
export interface TSPPGetPublicKeysOutput {
    /** 99-byte shielded address: signer address, nullifier public key, viewing public key. */
    readonly shieldedAddress: Uint8Array;

    /** Shielded key version used to derive these keys. */
    readonly version: ShieldedKeysVersion;
}

/** One ciphertext to decrypt. */
export interface TSPPDecryptRequest {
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
export type TSPPDecryptUtxosMethod = (input: TSPPDecryptUtxosInput) => Promise<TSPPDecryptUtxosOutput>;

/** Input for decrypting UTXO ciphertexts. */
export interface TSPPDecryptUtxosInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /** Ciphertexts to decrypt. Entries that cannot be decrypted return `undefined` at the corresponding index. */
    readonly requests: readonly TSPPDecryptRequest[];

    /** Shielded key version. Defaults to `'v1'` when omitted. */
    readonly version?: ShieldedKeysVersion;
}

/** Output of decrypting UTXO ciphertexts. */
export interface TSPPDecryptUtxosOutput {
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
export type TSPPGrantViewMethod = (input: TSPPGrantViewInput) => Promise<TSPPGrantViewOutput>;

/** Input for requesting a shielded view grant. */
export interface TSPPGrantViewInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /**
     * Requested lifetime in seconds. The wallet clamps this to
     * `1..SHIELDED_VIEW_GRANT_MAX_SECONDS` and sets the expiry from its own clock.
     */
    readonly durationSeconds: number;

    /** Shielded key version. Defaults to `'v1'` when omitted. */
    readonly version?: ShieldedKeysVersion;
}

/** Output of requesting a shielded view grant. */
export interface TSPPGrantViewOutput {
    /** Unix milliseconds on the wallet clock when the grant expires. */
    readonly expiresAt: number;
}

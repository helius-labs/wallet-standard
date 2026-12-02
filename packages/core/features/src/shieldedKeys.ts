import type { WalletAccount } from '@wallet-standard/base';

/** Name of the feature. Custom; not an official Solana feature. */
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

        /** Return the account's shielded address and derivation message version. */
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

/** Protocol recorded on view grants. Callers do not pass it. */
export const SHIELDED_KEYS_PROTOCOL = 'tspp-v1' as const;

/** Key derivation and cipher this feature implements. A later protocol can be added as an optional field. */
export type ShieldedKeysProtocol = typeof SHIELDED_KEYS_PROTOCOL;

/**
 * Solana off-chain message format signed to derive TSPP shielded keys:
 * - `'v1'`: 64-byte Solana off-chain v1 message (Anza sRFC 38, default).
 * - `'v0'`: 99-byte Solana off-chain v0 message (legacy).
 *
 * `'v0'` and `'v1'` produce distinct shielded identities (`nullifier_pk` and `viewing_sk`).
 * Wallets must fail closed when asked for an unsupported version and never silently fall back.
 */
export type ShieldedDerivationMessageVersion = 'v0' | 'v1';

/** Default off-chain derivation message format used when omitted. */
export const DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION: ShieldedDerivationMessageVersion = 'v1';

/** Byte length of a shielded address. */
export const SHIELDED_ADDRESS_LENGTH = 99;

/** Byte length of a tagged X25519 public key. */
export const TAGGED_X25519_PUBLIC_KEY_LENGTH = 33;

/** First byte of a tagged X25519 public key. */
export const X25519_PUBLIC_KEY_TAG = 0x04;

/** Byte length of the account nullifier secret returned by `decryptUtxos`. */
export const SHIELDED_NULLIFIER_SECRET_LENGTH = 31;

/** Longest view grant a wallet may issue. The wallet clamps longer requests. */
export const SHIELDED_VIEW_GRANT_MAX_SECONDS = 30 * 60;

/** Returns the account's public shielded address. */
export type TSPPGetPublicKeysMethod = (input: TSPPGetPublicKeysInput) => Promise<TSPPGetPublicKeysOutput>;

/** Input for returning the account's public shielded address. */
export interface TSPPGetPublicKeysInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /** Off-chain derivation message format. Defaults to `'v1'` when omitted. */
    readonly derivationMessageVersion?: ShieldedDerivationMessageVersion;
}

/** Output of returning the account's public shielded address. */
export interface TSPPGetPublicKeysOutput {
    /** 99-byte shielded address: signer address, nullifier public key, viewing public key. */
    readonly shieldedAddress: Uint8Array;

    /** Off-chain derivation message format used to derive these keys. */
    readonly derivationMessageVersion: ShieldedDerivationMessageVersion;
}

/** Cipher label of a ciphertext. */
export type TSPPDecryptLabel = 'transfer' | 'ringDeposit';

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

    /** Output slot index, a u32. Zero for a ring deposit. */
    readonly slotIndex: number;

    /** Cipher label. */
    readonly label: TSPPDecryptLabel;
}

/** Decrypts UTXO ciphertexts and returns the account's nullifier secret. */
export type TSPPDecryptUtxosMethod = (input: TSPPDecryptUtxosInput) => Promise<TSPPDecryptUtxosOutput>;

/** Input for decrypting UTXO ciphertexts. */
export interface TSPPDecryptUtxosInput {
    /** Account to use. */
    readonly account: WalletAccount;

    /** Ciphertexts to decrypt. A malformed request rejects the batch. */
    readonly requests: readonly TSPPDecryptRequest[];

    /** Off-chain derivation message format. Defaults to `'v1'` when omitted. */
    readonly derivationMessageVersion?: ShieldedDerivationMessageVersion;
}

/** Output of decrypting UTXO ciphertexts. */
export interface TSPPDecryptUtxosOutput {
    /**
     * Raw cipher output, one per request in request order, each as long as its
     * ciphertext. Unauthenticated: the caller must verify the decoded commitment.
     */
    readonly plaintexts: readonly Uint8Array[];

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

    /** Off-chain derivation message format. Defaults to `'v1'` when omitted. */
    readonly derivationMessageVersion?: ShieldedDerivationMessageVersion;
}

/** Output of requesting a shielded view grant. */
export interface TSPPGrantViewOutput {
    /** Unix milliseconds on the wallet clock when the grant expires. */
    readonly expiresAt: number;
}

import * as WalletAdapterBase from '@solana/wallet-adapter-base';
import {
    PrivacyRingsKeysError,
    type DecryptPrivacyRingsUtxosInput,
    type GetPrivacyRingsPublicKeysInput,
    type GrantPrivacyRingsViewInput,
} from '@solana/wallet-standard-util';

const { WalletAccountError, WalletConfigError, WalletError, WalletNotConnectedError } = WalletAdapterBase;

export type { DecryptPrivacyRingsUtxosInput, GetPrivacyRingsPublicKeysInput, GrantPrivacyRingsViewInput };

type WalletErrorConstructor = new (message?: string, error?: unknown) => WalletAdapterBase.WalletError;

class FallbackWalletPrivacyRingsKeysError extends WalletError {
    name = 'WalletPrivacyRingsKeysError';
}

/**
 * The wallet denied or failed a Privacy Rings keys request. Wallet error details are dropped.
 * Uses `@solana/wallet-adapter-base`'s `WalletPrivacyRingsKeysError` when present so `instanceof` works across packages.
 */
export const WalletPrivacyRingsKeysError: WalletErrorConstructor =
    (WalletAdapterBase as { WalletPrivacyRingsKeysError?: WalletErrorConstructor }).WalletPrivacyRingsKeysError ??
    FallbackWalletPrivacyRingsKeysError;
export type WalletPrivacyRingsKeysError = WalletAdapterBase.WalletError;

/**
 * Match by `name` as well as `instanceof`, so a second installed copy of
 * `@solana/wallet-standard-util` (or a mixed CJS/ESM load) still maps to the right error.
 */
function isPrivacyRingsKeysError(cause: unknown): cause is PrivacyRingsKeysError {
    return (
        cause instanceof PrivacyRingsKeysError ||
        (cause instanceof Error &&
            cause.name === 'PrivacyRingsKeysError' &&
            typeof (cause as { code?: unknown }).code === 'string')
    );
}

/** Map a framework-agnostic {@link PrivacyRingsKeysError} to the corresponding legacy Wallet Adapter error. */
export function mapPrivacyRingsKeysError(cause: unknown): WalletAdapterBase.WalletError {
    if (isPrivacyRingsKeysError(cause)) {
        switch (cause.code) {
            case 'NOT_CONNECTED':
                return new WalletNotConnectedError();
            case 'UNSUPPORTED_ACCOUNT':
            case 'ACCOUNT_CHANGED':
                return new WalletAccountError(cause.message);
            case 'UNSUPPORTED_FEATURE':
            case 'UNSUPPORTED_VERSION':
            case 'INVALID_INPUT':
                return new WalletConfigError(cause.message);
            case 'WALLET_FAILED':
            case 'INVALID_OUTPUT':
                return new WalletPrivacyRingsKeysError(cause.message);
        }
    }
    if (cause instanceof WalletError) return cause;
    return new WalletPrivacyRingsKeysError('Privacy Rings keys request failed');
}

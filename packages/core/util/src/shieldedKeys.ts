import {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    type ShieldedDerivationMessageVersion,
} from '@solana/wallet-standard-features';
import { copyBytes } from './util.js';

const encoder = new TextEncoder();

/** "\xffsolana offchain" */
const OFFCHAIN_MESSAGE_PREFIX = new Uint8Array([0xff, ...encoder.encode('solana offchain')]);
/** ASCII `"TSPP/derive/v1"` */
const TSPP_DERIVATION_PAYLOAD = encoder.encode('TSPP/derive/v1');
/** `sha256("TSPP/derive/v1")` */
const TSPP_APPLICATION_DOMAIN = new Uint8Array([
    0x1d, 0x32, 0xa8, 0x85, 0x33, 0xaf, 0x12, 0xd3, 0x5e, 0x5a, 0xc6, 0xfc, 0xe8, 0x17, 0xa4, 0xcb, 0x81, 0x0b, 0xcc,
    0x41, 0x15, 0x38, 0x6b, 0x14, 0xa7, 0x8e, 0x8b, 0x2e, 0xf0, 0x9d, 0x86, 0x4c,
]);

/**
 * Build the serialized Solana off-chain key derivation message for `tspp-v1`:
 * - `'v1'` (default, 64 bytes, Anza sRFC 38): `prefix(16) || 0x01 || 0x01 || signer(32) || "TSPP/derive/v1"`
 * - `'v0'` (legacy, 99 bytes): `prefix(16) || 0x00 || sha256("TSPP/derive/v1")(32) || 0x00 || 0x01 || signer(32) || 0x0e00 || "TSPP/derive/v1"`
 */
export function buildKeyDerivationMessage(
    signerPublicKey: Uint8Array,
    derivationMessageVersion: ShieldedDerivationMessageVersion = DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
): Uint8Array {
    const signer = copyBytes(signerPublicKey);
    if (!signer || signer.length !== 32) {
        throw new RangeError('Signer public key must be 32 bytes');
    }
    const version = assertDerivationMessageVersion(derivationMessageVersion);
    if (version === 'v1') {
        return concatBytes(
            OFFCHAIN_MESSAGE_PREFIX,
            new Uint8Array([0x01, 0x01]), // off-chain message v1, 1 signer
            signer,
            TSPP_DERIVATION_PAYLOAD
        );
    }
    return concatBytes(
        OFFCHAIN_MESSAGE_PREFIX,
        new Uint8Array([0x00]), // off-chain message v0
        TSPP_APPLICATION_DOMAIN,
        new Uint8Array([0x00, 0x01]), // restricted ASCII format, 1 signer
        signer,
        new Uint8Array([TSPP_DERIVATION_PAYLOAD.length & 0xff, (TSPP_DERIVATION_PAYLOAD.length >> 8) & 0xff]),
        TSPP_DERIVATION_PAYLOAD
    );
}

/** Scope identifying a shielded view grant. */
export interface ShieldedViewGrantScope {
    /** Origin taken from the wallet transport. */
    readonly origin: string;
    /** Connected account address. */
    readonly account: string;
    /** Off-chain derivation message format covered by this grant. Defaults to `'v1'`. */
    readonly derivationMessageVersion?: ShieldedDerivationMessageVersion;
}

/** Permission for one origin to decrypt for one account until `expiresAt`. Holds no key material. */
export interface ShieldedViewGrant {
    readonly origin: string;
    readonly account: string;
    readonly derivationMessageVersion: ShieldedDerivationMessageVersion;
    /** Unix milliseconds on the wallet clock. */
    readonly expiresAt: number;
}

export interface ShieldedViewGrantRequest extends ShieldedViewGrantScope {
    /** Requested lifetime. Clamped to `1..SHIELDED_VIEW_GRANT_MAX_SECONDS` when a new grant is stored. */
    readonly durationSeconds: number;
    /** Wallet clock, unix milliseconds. */
    readonly now: number;
}

/**
 * Session record of view grants. The wallet prompts, then calls {@link ShieldedViewGrantStore.grant}.
 * A later decrypt calls {@link ShieldedViewGrantStore.get} and skips the prompt on a hit.
 * Call {@link ShieldedViewGrantStore.revokeAccount} on lock, disconnect, and account switch.
 */
export class ShieldedViewGrantStore {
    #grants = new Map<string, ShieldedViewGrant>();

    /** Live grant for this origin, account, and derivation message version, or `null` when missing or expired. */
    get(scope: ShieldedViewGrantScope & { readonly now: number }): ShieldedViewGrant | null {
        const version = assertDerivationMessageVersion(
            scope.derivationMessageVersion ?? DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
        );
        const key = grantKey(scope.origin, scope.account, version);
        const grant = this.#grants.get(key);
        if (!grant) return null;
        if (grant.expiresAt <= scope.now) {
            this.#grants.delete(key);
            return null;
        }
        return grant;
    }

    /**
     * Return the live grant, or store a new one. Does not extend a live grant.
     * Call this only after the user approves, or when {@link ShieldedViewGrantStore.get} already returned a grant.
     */
    grant(request: ShieldedViewGrantRequest): ShieldedViewGrant {
        const version = assertDerivationMessageVersion(
            request.derivationMessageVersion ?? DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
        );
        const existing = this.get({
            origin: request.origin,
            account: request.account,
            derivationMessageVersion: version,
            now: request.now,
        });
        if (existing) return existing;
        if (!request.origin || !request.account) {
            throw new RangeError('Shielded view grant requires an origin and an account');
        }
        if (!Number.isFinite(request.now)) {
            throw new RangeError('Shielded view grant requires a finite wallet clock');
        }
        if (!Number.isFinite(request.durationSeconds) || request.durationSeconds < 1) {
            throw new RangeError('Shielded view grant duration must be at least 1 second');
        }
        const seconds = Math.min(Math.floor(request.durationSeconds), SHIELDED_VIEW_GRANT_MAX_SECONDS);
        const grant: ShieldedViewGrant = {
            origin: request.origin,
            account: request.account,
            derivationMessageVersion: version,
            expiresAt: request.now + seconds * 1000,
        };
        this.#grants.set(grantKey(request.origin, request.account, version), grant);
        return grant;
    }

    revoke(scope: ShieldedViewGrantScope): void {
        const version = assertDerivationMessageVersion(
            scope.derivationMessageVersion ?? DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
        );
        this.#grants.delete(grantKey(scope.origin, scope.account, version));
    }

    /** Drop every grant for an account, across origins and derivation message versions. */
    revokeAccount(account: string): void {
        for (const [key, grant] of this.#grants) {
            if (grant.account === account) this.#grants.delete(key);
        }
    }

    clear(): void {
        this.#grants.clear();
    }
}

function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
    const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

function grantKey(origin: string, account: string, derivationMessageVersion: ShieldedDerivationMessageVersion): string {
    return JSON.stringify([derivationMessageVersion, origin, account]);
}

function assertDerivationMessageVersion(
    derivationMessageVersion: ShieldedDerivationMessageVersion
): ShieldedDerivationMessageVersion {
    if (derivationMessageVersion !== 'v0' && derivationMessageVersion !== 'v1') {
        throw new RangeError('Shielded derivation message version must be "v0" or "v1"');
    }
    return derivationMessageVersion;
}

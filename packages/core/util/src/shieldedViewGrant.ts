import {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    SHIELDED_VIEW_GRANT_MAX_SECONDS,
    type ShieldedDerivationMessageVersion,
    type ShieldedKeysProtocol,
} from '@solana/wallet-standard-features';

/** Permission for one origin to decrypt for one account until `expiresAt`. Holds no key material. */
export interface ShieldedViewGrant {
    /** Origin taken from the wallet transport. */
    readonly origin: string;
    /** Connected account address. */
    readonly account: string;
    readonly protocol: ShieldedKeysProtocol;
    readonly derivationMessageVersion: ShieldedDerivationMessageVersion;
    /** Unix milliseconds on the wallet clock. */
    readonly expiresAt: number;
}

export interface ShieldedViewGrantRequest {
    readonly origin: string;
    readonly account: string;
    readonly protocol: ShieldedKeysProtocol;
    /** Off-chain derivation message format covered by this grant. Defaults to `'v1'`. */
    readonly derivationMessageVersion?: ShieldedDerivationMessageVersion;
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

    /**
     * Live grant for this origin, account, protocol, and derivation message version, or `null` when
     * missing or expired.
     */
    get(
        origin: string,
        account: string,
        protocol: ShieldedKeysProtocol,
        now: number,
        derivationMessageVersion: ShieldedDerivationMessageVersion = DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
    ): ShieldedViewGrant | null {
        const version = assertDerivationMessageVersion(derivationMessageVersion);
        const key = grantKey(origin, account, protocol, version);
        const grant = this.#grants.get(key);
        if (!grant) return null;
        if (grant.expiresAt <= now) {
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
        const existing = this.get(request.origin, request.account, request.protocol, request.now, version);
        if (existing) return existing;
        assertIdentity(request.origin, request.account, request.now);
        const seconds = clampDuration(request.durationSeconds);
        const grant: ShieldedViewGrant = {
            origin: request.origin,
            account: request.account,
            protocol: request.protocol,
            derivationMessageVersion: version,
            expiresAt: request.now + seconds * 1000,
        };
        this.#grants.set(grantKey(request.origin, request.account, request.protocol, version), grant);
        return grant;
    }

    revoke(
        origin: string,
        account: string,
        protocol: ShieldedKeysProtocol,
        derivationMessageVersion: ShieldedDerivationMessageVersion = DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION
    ): void {
        const version = assertDerivationMessageVersion(derivationMessageVersion);
        this.#grants.delete(grantKey(origin, account, protocol, version));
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

function grantKey(
    origin: string,
    account: string,
    protocol: ShieldedKeysProtocol,
    derivationMessageVersion: ShieldedDerivationMessageVersion
): string {
    return JSON.stringify([protocol, derivationMessageVersion, origin, account]);
}

function assertDerivationMessageVersion(
    derivationMessageVersion: ShieldedDerivationMessageVersion
): ShieldedDerivationMessageVersion {
    if (derivationMessageVersion !== 'v0' && derivationMessageVersion !== 'v1') {
        throw new RangeError('Shielded derivation message version must be "v0" or "v1"');
    }
    return derivationMessageVersion;
}

function assertIdentity(origin: string, account: string, now: number): void {
    if (origin === '' || account === '') {
        throw new RangeError('Shielded view grant requires an origin and an account');
    }
    if (!Number.isFinite(now)) {
        throw new RangeError('Shielded view grant requires a finite wallet clock');
    }
}

function clampDuration(durationSeconds: number): number {
    if (!Number.isFinite(durationSeconds) || durationSeconds < 1) {
        throw new RangeError('Shielded view grant duration must be at least 1 second');
    }
    return Math.min(Math.floor(durationSeconds), SHIELDED_VIEW_GRANT_MAX_SECONDS);
}

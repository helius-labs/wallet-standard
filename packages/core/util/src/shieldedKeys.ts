import { DEFAULT_SHIELDED_KEYS_VERSION, type ShieldedKeysVersion } from '@solana/wallet-standard-features';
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

// Static envelope headers/footers: v1 = prefix || 0x01 || 0x01; v0 = prefix || 0x00 || domain || 0x00 || 0x01
const V1_HEADER = new Uint8Array([...OFFCHAIN_MESSAGE_PREFIX, 0x01, 0x01]);
const V0_HEADER = new Uint8Array([...OFFCHAIN_MESSAGE_PREFIX, 0x00, ...TSPP_APPLICATION_DOMAIN, 0x00, 0x01]);
const V0_PAYLOAD = new Uint8Array([
    TSPP_DERIVATION_PAYLOAD.length & 0xff,
    (TSPP_DERIVATION_PAYLOAD.length >> 8) & 0xff,
    ...TSPP_DERIVATION_PAYLOAD,
]);

/**
 * Build the serialized Solana off-chain key derivation message for `tspp-v1`:
 * - `'v1'` (default, 64 bytes, Anza sRFC 38): `prefix(16) || 0x01 || 0x01 || signer(32) || "TSPP/derive/v1"`
 * - `'v0'` (legacy, 99 bytes): `prefix(16) || 0x00 || sha256("TSPP/derive/v1")(32) || 0x00 || 0x01 || signer(32) || 0x0e00 || "TSPP/derive/v1"`
 *
 * Constructed as raw bytes (not a single UTF-8 string) because the leading `0xff` and the
 * 32-byte `signer` public key are binary fields in the Anza sRFC 38 wire envelope; UTF-8
 * encoding them would change the signed bytes and break key derivation compatibility.
 */
export function buildKeyDerivationMessage(
    signerPublicKey: Uint8Array,
    version: ShieldedKeysVersion = DEFAULT_SHIELDED_KEYS_VERSION
): Uint8Array {
    const signer = copyBytes(signerPublicKey);
    if (!signer || signer.length !== 32) {
        throw new RangeError('Signer public key must be 32 bytes');
    }
    if (version !== 'v0' && version !== 'v1') {
        throw new RangeError('Shielded keys version must be "v0" or "v1"');
    }
    return version === 'v1'
        ? new Uint8Array([...V1_HEADER, ...signer, ...TSPP_DERIVATION_PAYLOAD])
        : new Uint8Array([...V0_HEADER, ...signer, ...V0_PAYLOAD]);
}

import {
    DEFAULT_SHIELDED_DERIVATION_MESSAGE_VERSION,
    type ShieldedDerivationMessageVersion,
} from '@solana/wallet-standard-features';
import { copyBytes } from './util.js';

const encoder = new TextEncoder();

function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
    }
    return out;
}

/** "\xffsolana offchain" */
const OFFCHAIN_MESSAGE_PREFIX = concatBytes(new Uint8Array([0xff]), encoder.encode('solana offchain'));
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
    if (derivationMessageVersion === 'v1') {
        return concatBytes(
            OFFCHAIN_MESSAGE_PREFIX,
            new Uint8Array([
                0x01, // off-chain message version 1
                0x01, // signer count
            ]),
            signer,
            TSPP_DERIVATION_PAYLOAD
        );
    }
    if (derivationMessageVersion === 'v0') {
        return concatBytes(
            OFFCHAIN_MESSAGE_PREFIX,
            new Uint8Array([0x00]), // off-chain message version 0
            TSPP_APPLICATION_DOMAIN,
            new Uint8Array([
                0x00, // restricted ASCII format
                0x01, // signer count
            ]),
            signer,
            new Uint8Array([TSPP_DERIVATION_PAYLOAD.length & 0xff, (TSPP_DERIVATION_PAYLOAD.length >> 8) & 0xff]),
            TSPP_DERIVATION_PAYLOAD
        );
    }
    throw new RangeError('Shielded derivation message version must be "v0" or "v1"');
}

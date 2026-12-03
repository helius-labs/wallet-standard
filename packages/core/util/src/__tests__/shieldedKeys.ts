import { runInNewContext } from 'node:vm';
import { buildKeyDerivationMessage } from '../shieldedKeys.js';

describe('buildKeyDerivationMessage', () => {
    const GOLDEN_V0_HEX_07 =
        'ff736f6c616e61206f6666636861696e' +
        '00' +
        '1d32a88533af12d35e5ac6fce817a4cb810bcc4115386b14a78e8b2ef09d864c' +
        '00' +
        '01' +
        '07'.repeat(32) +
        '0e00' +
        '545350502f6465726976652f7631';

    const GOLDEN_V1_HEX_07 =
        'ff736f6c616e61206f6666636861696e' + '01' + '01' + '07'.repeat(32) + '545350502f6465726976652f7631';

    it('builds the 64-byte v1 (default) and 99-byte v0 (legacy) golden vectors', () => {
        const signer = new Uint8Array(32).fill(0x07);
        const v1Default = buildKeyDerivationMessage(signer);
        const v1 = buildKeyDerivationMessage(signer, 'v1');
        const v0 = buildKeyDerivationMessage(signer, 'v0');

        expect(v1Default.length).toBe(64);
        expect(Buffer.from(v1Default).toString('hex')).toBe(GOLDEN_V1_HEX_07);
        expect(v1).toEqual(v1Default);
        expect(v0.length).toBe(99);
        expect(Buffer.from(v0).toString('hex')).toBe(GOLDEN_V0_HEX_07);
    });

    it('accepts a cross-realm Uint8Array', () => {
        const foreign = runInNewContext('new Uint8Array(32).fill(7)') as Uint8Array;
        expect(foreign instanceof Uint8Array).toBe(false);
        expect(Buffer.from(buildKeyDerivationMessage(foreign)).toString('hex')).toBe(GOLDEN_V1_HEX_07);
    });

    it('rejects invalid signer length or version', () => {
        expect(() => buildKeyDerivationMessage(new Uint8Array(31))).toThrow(RangeError);
        expect(() => buildKeyDerivationMessage(new Uint8Array(32), 'v2' as 'v1')).toThrow(RangeError);
    });
});

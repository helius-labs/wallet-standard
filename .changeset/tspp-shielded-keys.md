---
'@solana/wallet-standard-features': minor
'@solana/wallet-standard-util': minor
'@solana/wallet-standard-wallet-adapter-base': minor
---

Add the `tspp:shieldedKeys` feature (`getPublicKeys`, `decryptUtxos`, `grantView`) with `ShieldedKeysVersion`
(`'v1'` default, `'v0'` legacy), `buildKeyDerivationMessage`, and `StandardWalletAdapter` methods
`getShieldedPublicKeys`, `decryptShieldedUtxos`, and `grantShieldedView`.

---
'@solana/wallet-standard-features': minor
'@solana/wallet-standard-util': minor
'@solana/wallet-standard-wallet-adapter-base': minor
---

Add the custom `tspp:shieldedKeys` feature (`getPublicKeys`, `decryptUtxos`, `grantView`) with optional
`derivationMessageVersion` (`'v1'` default, `'v0'` legacy), `buildKeyDerivationMessage`, `ShieldedViewGrantStore`,
and `StandardWalletAdapter` methods `getShieldedPublicKeys`, `decryptShieldedUtxos`, and `grantShieldedView`.
Legacy adapters with these methods expose the feature when wrapped.

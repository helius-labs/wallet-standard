---
'@solana/wallet-standard-features': minor
'@solana/wallet-standard-util': minor
'@solana/wallet-standard-wallet-adapter-base': minor
---

Add the `privacyRings:key` feature (`getPublicKeys`, `decryptUtxos`, `grantView`) with `PrivacyRingsKeyDerivationVersion`
(`'v1'` default, `'v0'` legacy), `buildKeyDerivationMessage`, and `StandardWalletAdapter` methods
`getPrivacyRingsPublicKeys`, `decryptPrivacyRingsUtxos`, and `grantPrivacyRingsView`. `@solana/wallet-standard-util` exports the
framework-agnostic `getPrivacyRingsKeysClient`, `getPrivacyRingsKeysSupportedVersions`, and `PrivacyRingsKeysError`.

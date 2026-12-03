import {
    BaseWalletAdapter,
    isVersionedTransaction,
    type SendTransactionOptions,
    type StandardWalletAdapter as StandardWalletAdapterType,
    type SupportedTransactionVersions,
    WalletAccountError,
    type WalletAdapterCompatibleStandardWallet,
    WalletConfigError,
    WalletConnectionError,
    WalletDisconnectedError,
    WalletDisconnectionError,
    WalletError,
    type WalletName,
    WalletNotConnectedError,
    WalletNotReadyError,
    WalletPublicKeyError,
    WalletReadyState,
    WalletSendTransactionError,
    WalletSignInError,
    WalletSignMessageError,
    WalletSignTransactionError,
} from '@solana/wallet-adapter-base';
import {
    DEFAULT_SHIELDED_KEYS_VERSION,
    type ShieldedKeysVersion,
    SolanaSignAndSendTransaction,
    type SolanaSignAndSendTransactionFeature,
    SolanaSignIn,
    type SolanaSignInInput,
    type SolanaSignInOutput,
    SolanaSignMessage,
    SolanaSignTransaction,
    type SolanaSignTransactionFeature,
    type TSPPDecryptUtxosOutput,
    type TSPPGetPublicKeysOutput,
    type TSPPGrantViewOutput,
    TSPPShieldedKeys,
    type TSPPShieldedKeysFeature,
} from '@solana/wallet-standard-features';
import { getChainForEndpoint, getCommitment } from '@solana/wallet-standard-util';
import type { Connection, TransactionSignature } from '@solana/web3.js';
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import type { WalletAccount } from '@wallet-standard/base';
import {
    StandardConnect,
    type StandardConnectInput,
    StandardDisconnect,
    StandardEvents,
    type StandardEventsListeners,
} from '@wallet-standard/features';
import { arraysEqual } from '@wallet-standard/wallet';
import bs58 from 'bs58';
import {
    checkDecryptUtxosOutput,
    checkGrantViewOutput,
    checkPublicKeysOutput,
    type DecryptShieldedUtxosInput,
    type GetShieldedPublicKeysInput,
    getShieldedKeysFeature,
    type GrantShieldedViewInput,
    isRecord,
    parseDecryptRequests,
    parseGrantViewDuration,
    parseShieldedKeysVersion,
    WalletShieldedKeysError,
} from './shieldedKeys.js';

/** TODO: docs */
export interface StandardWalletAdapterConfig {
    wallet: WalletAdapterCompatibleStandardWallet;
}

/** TODO: docs */
export class StandardWalletAdapter extends BaseWalletAdapter implements StandardWalletAdapterType {
    #account: WalletAccount | null;
    #publicKey: PublicKey | null;
    #connecting: boolean;
    #disconnecting: boolean;
    #off: (() => void) | null;
    #supportedTransactionVersions: SupportedTransactionVersions;
    #supportedShieldedKeysVersions: readonly ShieldedKeysVersion[] | undefined;
    readonly #wallet: WalletAdapterCompatibleStandardWallet;
    readonly #readyState: WalletReadyState =
        typeof window === 'undefined' || typeof document === 'undefined'
            ? WalletReadyState.Unsupported
            : WalletReadyState.Installed;

    get name() {
        return this.#wallet.name as WalletName;
    }

    get url() {
        return 'https://github.com/solana-labs/wallet-standard';
    }

    get icon() {
        return this.#wallet.icon;
    }

    get readyState() {
        return this.#readyState;
    }

    get publicKey() {
        return this.#publicKey;
    }

    get connecting() {
        return this.#connecting;
    }

    get supportedTransactionVersions() {
        return this.#supportedTransactionVersions;
    }

    get supportedShieldedKeysVersions(): readonly ShieldedKeysVersion[] | undefined {
        return this.#supportedShieldedKeysVersions;
    }

    get wallet(): WalletAdapterCompatibleStandardWallet {
        return this.#wallet;
    }

    get standard() {
        return true as const;
    }

    constructor({ wallet }: StandardWalletAdapterConfig) {
        super();

        this.#wallet = wallet;
        this.#account = null;
        this.#publicKey = null;
        this.#connecting = false;
        this.#disconnecting = false;
        this.#off = this.#wallet.features[StandardEvents].on('change', this.#changed);

        this.#reset();
    }

    destroy(): void {
        this.#account = null;
        this.#publicKey = null;
        this.#connecting = false;
        this.#disconnecting = false;
        this.#supportedShieldedKeysVersions = undefined;

        const off = this.#off;
        if (off) {
            this.#off = null;
            off();
        }
    }

    async autoConnect(): Promise<void> {
        return this.#connect({ silent: true });
    }

    async connect(): Promise<void> {
        return this.#connect();
    }

    async #connect(input?: StandardConnectInput): Promise<void> {
        try {
            if (this.connected || this.connecting) return;
            if (this.#readyState !== WalletReadyState.Installed) throw new WalletNotReadyError();

            this.#connecting = true;

            if (!this.#wallet.accounts.length) {
                try {
                    await this.#wallet.features[StandardConnect].connect(input);
                } catch (error: any) {
                    throw new WalletConnectionError(error?.message, error);
                }
            }

            const account = this.#wallet.accounts[0];
            if (!account) throw new WalletAccountError();

            this.#connected(account);
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        } finally {
            this.#connecting = false;
        }
    }

    async disconnect(): Promise<void> {
        if (StandardDisconnect in this.#wallet.features) {
            try {
                this.#disconnecting = true;
                await this.#wallet.features[StandardDisconnect].disconnect();
            } catch (error: any) {
                this.emit('error', new WalletDisconnectionError(error?.message, error));
            } finally {
                this.#disconnecting = false;
            }
        }

        this.#disconnected();
    }

    #connected(account: WalletAccount) {
        let publicKey: PublicKey;
        try {
            // Use account.address instead of account.publicKey since address could be a PDA
            publicKey = new PublicKey(account.address);
        } catch (error: any) {
            throw new WalletPublicKeyError(error?.message, error);
        }

        this.#account = account;
        this.#publicKey = publicKey;
        this.#reset();
        this.emit('connect', publicKey);
    }

    #disconnected(): void {
        this.#account = null;
        this.#publicKey = null;
        this.#reset();
        this.emit('disconnect');
    }

    #reset() {
        const supportedTransactionVersions =
            SolanaSignAndSendTransaction in this.#wallet.features
                ? this.#wallet.features[SolanaSignAndSendTransaction].supportedTransactionVersions
                : this.#wallet.features[SolanaSignTransaction].supportedTransactionVersions;
        this.#supportedTransactionVersions = arraysEqual(supportedTransactionVersions, ['legacy'])
            ? null
            : new Set(supportedTransactionVersions);

        if (SolanaSignTransaction in this.#wallet.features && this.#account?.features.includes(SolanaSignTransaction)) {
            this.signTransaction = this.#signTransaction;
            this.signAllTransactions = this.#signAllTransactions;
        } else {
            delete this.signTransaction;
            delete this.signAllTransactions;
        }

        if (SolanaSignMessage in this.#wallet.features && this.#account?.features.includes(SolanaSignMessage)) {
            this.signMessage = this.#signMessage;
        } else {
            delete this.signMessage;
        }

        const shieldedKeys = getShieldedKeysFeature(this.#wallet.features);
        if (shieldedKeys && this.#account?.features.includes(TSPPShieldedKeys)) {
            this.#supportedShieldedKeysVersions = shieldedKeys.supportedVersions;
            this.getShieldedPublicKeys = this.#getShieldedPublicKeys;
            this.decryptShieldedUtxos = this.#decryptShieldedUtxos;
            this.grantShieldedView = this.#grantShieldedView;
        } else {
            this.#supportedShieldedKeysVersions = undefined;
            delete this.getShieldedPublicKeys;
            delete this.decryptShieldedUtxos;
            delete this.grantShieldedView;
        }

        if (SolanaSignIn in this.#wallet.features) {
            this.signIn = this.#signIn;
        } else {
            delete this.signIn;
        }
    }

    #changed: StandardEventsListeners['change'] = (properties) => {
        // If accounts have changed on the wallet, reflect this on the adapter.
        if ('accounts' in properties) {
            const account = this.#wallet.accounts[0];
            // If the adapter isn't connected, or is disconnecting, or the first account hasn't changed, do nothing.
            if (this.#account && !this.#disconnecting && account !== this.#account) {
                // If there's a connected account, connect the adapter. Otherwise, disconnect it.
                if (account) {
                    // Connect the adapter.
                    this.#connected(account);
                } else {
                    // Emit an error because the wallet spontaneously disconnected.
                    this.emit('error', new WalletDisconnectedError());
                    // Disconnect the adapter.
                    this.#disconnected();
                }
            }
        }

        // After reflecting account changes, if features have changed on the wallet, reflect this on the adapter.
        if ('features' in properties) {
            this.#reset();
        }
    };

    async sendTransaction<T extends Transaction | VersionedTransaction>(
        transaction: T,
        connection: Connection,
        options: SendTransactionOptions = {}
    ): Promise<TransactionSignature> {
        try {
            const account = this.#account;
            if (!account) throw new WalletNotConnectedError();

            let feature: typeof SolanaSignAndSendTransaction | typeof SolanaSignTransaction;
            if (SolanaSignAndSendTransaction in this.#wallet.features) {
                if (account.features.includes(SolanaSignAndSendTransaction)) {
                    feature = SolanaSignAndSendTransaction;
                } else if (
                    SolanaSignTransaction in this.#wallet.features &&
                    account.features.includes(SolanaSignTransaction)
                ) {
                    feature = SolanaSignTransaction;
                } else {
                    throw new WalletAccountError();
                }
            } else if (SolanaSignTransaction in this.#wallet.features) {
                if (!account.features.includes(SolanaSignTransaction)) throw new WalletAccountError();
                feature = SolanaSignTransaction;
            } else {
                throw new WalletConfigError();
            }

            const chain = getChainForEndpoint(connection.rpcEndpoint);
            if (!account.chains.includes(chain)) throw new WalletSendTransactionError();

            try {
                const { signers, ...sendOptions } = options;

                let serializedTransaction: Uint8Array;
                if (isVersionedTransaction(transaction)) {
                    signers?.length && transaction.sign(signers);
                    serializedTransaction = transaction.serialize();
                } else {
                    transaction = (await this.prepareTransaction(transaction, connection, sendOptions)) as T;
                    signers?.length && (transaction as Transaction).partialSign(...signers);
                    serializedTransaction = new Uint8Array(
                        (transaction as Transaction).serialize({
                            requireAllSignatures: false,
                            verifySignatures: false,
                        })
                    );
                }

                if (feature === SolanaSignAndSendTransaction) {
                    const [output] = await (this.#wallet.features as SolanaSignAndSendTransactionFeature)[
                        SolanaSignAndSendTransaction
                    ].signAndSendTransaction({
                        account,
                        chain,
                        transaction: serializedTransaction,
                        options: {
                            preflightCommitment: getCommitment(
                                sendOptions.preflightCommitment || connection.commitment
                            ),
                            skipPreflight: sendOptions.skipPreflight,
                            maxRetries: sendOptions.maxRetries,
                            minContextSlot: sendOptions.minContextSlot,
                        },
                    });

                    return bs58.encode(output!.signature);
                } else {
                    const [output] = await (this.#wallet.features as SolanaSignTransactionFeature)[
                        SolanaSignTransaction
                    ].signTransaction({
                        account,
                        chain,
                        transaction: serializedTransaction,
                        options: {
                            preflightCommitment: getCommitment(
                                sendOptions.preflightCommitment || connection.commitment
                            ),
                            minContextSlot: sendOptions.minContextSlot,
                        },
                    });

                    return await connection.sendRawTransaction(output!.signedTransaction, {
                        ...sendOptions,
                        preflightCommitment: getCommitment(sendOptions.preflightCommitment || connection.commitment),
                    });
                }
            } catch (error: any) {
                if (error instanceof WalletError) throw error;
                throw new WalletSendTransactionError(error?.message, error);
            }
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        }
    }

    signTransaction: (<T extends Transaction | VersionedTransaction>(transaction: T) => Promise<T>) | undefined;
    async #signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T> {
        try {
            const account = this.#account;
            if (!account) throw new WalletNotConnectedError();

            if (!(SolanaSignTransaction in this.#wallet.features)) throw new WalletConfigError();
            if (!account.features.includes(SolanaSignTransaction)) throw new WalletAccountError();

            try {
                const signedTransactions = await this.#wallet.features[SolanaSignTransaction].signTransaction({
                    account,
                    transaction: isVersionedTransaction(transaction)
                        ? transaction.serialize()
                        : new Uint8Array(
                              transaction.serialize({
                                  requireAllSignatures: false,
                                  verifySignatures: false,
                              })
                          ),
                });

                const serializedTransaction = signedTransactions[0]!.signedTransaction;

                return (
                    isVersionedTransaction(transaction)
                        ? VersionedTransaction.deserialize(serializedTransaction)
                        : Transaction.from(serializedTransaction)
                ) as T;
            } catch (error: any) {
                if (error instanceof WalletError) throw error;
                throw new WalletSignTransactionError(error?.message, error);
            }
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        }
    }

    signAllTransactions: (<T extends Transaction | VersionedTransaction>(transaction: T[]) => Promise<T[]>) | undefined;
    async #signAllTransactions<T extends Transaction | VersionedTransaction>(transactions: T[]): Promise<T[]> {
        try {
            const account = this.#account;
            if (!account) throw new WalletNotConnectedError();

            if (!(SolanaSignTransaction in this.#wallet.features)) throw new WalletConfigError();
            if (!account.features.includes(SolanaSignTransaction)) throw new WalletAccountError();

            try {
                const signedTransactions = await this.#wallet.features[SolanaSignTransaction].signTransaction(
                    ...transactions.map((transaction) => ({
                        account,
                        transaction: isVersionedTransaction(transaction)
                            ? transaction.serialize()
                            : new Uint8Array(
                                  transaction.serialize({
                                      requireAllSignatures: false,
                                      verifySignatures: false,
                                  })
                              ),
                    }))
                );

                return transactions.map((transaction, index) => {
                    const signedTransaction = signedTransactions[index]!.signedTransaction;

                    return (
                        isVersionedTransaction(transaction)
                            ? VersionedTransaction.deserialize(signedTransaction)
                            : Transaction.from(signedTransaction)
                    ) as T;
                });
            } catch (error: any) {
                throw new WalletSignTransactionError(error?.message, error);
            }
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        }
    }

    signMessage: ((message: Uint8Array) => Promise<Uint8Array>) | undefined;
    async #signMessage(message: Uint8Array): Promise<Uint8Array> {
        try {
            const account = this.#account;
            if (!account) throw new WalletNotConnectedError();

            if (!(SolanaSignMessage in this.#wallet.features)) throw new WalletConfigError();
            if (!account.features.includes(SolanaSignMessage)) throw new WalletAccountError();

            try {
                const signedMessages = await this.#wallet.features[SolanaSignMessage].signMessage({
                    account,
                    message,
                });

                return signedMessages[0]!.signature;
            } catch (error: any) {
                throw new WalletSignMessageError(error?.message, error);
            }
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        }
    }

    getShieldedPublicKeys: ((input?: GetShieldedPublicKeysInput) => Promise<TSPPGetPublicKeysOutput>) | undefined;
    async #getShieldedPublicKeys(input?: GetShieldedPublicKeysInput): Promise<TSPPGetPublicKeysOutput> {
        return await this.#callShieldedKeys(
            () => {
                if (input !== undefined && !isRecord(input)) {
                    throw new WalletConfigError('Malformed getPublicKeys input');
                }
                return { version: parseShieldedKeysVersion(input?.version) };
            },
            (feature, account, { version }) => feature.getPublicKeys({ account, ...(version && { version }) }),
            (output, { version }, expectedSignerPublicKey) =>
                checkPublicKeysOutput(version ?? DEFAULT_SHIELDED_KEYS_VERSION, expectedSignerPublicKey, output)
        );
    }

    decryptShieldedUtxos: ((input: DecryptShieldedUtxosInput) => Promise<TSPPDecryptUtxosOutput>) | undefined;
    async #decryptShieldedUtxos(input: DecryptShieldedUtxosInput): Promise<TSPPDecryptUtxosOutput> {
        return await this.#callShieldedKeys(
            () => {
                if (!isRecord(input)) throw new WalletConfigError('Malformed decryptUtxos input');
                return {
                    requests: parseDecryptRequests(input.requests),
                    version: parseShieldedKeysVersion(input.version),
                };
            },
            (feature, account, { requests, version }) =>
                feature.decryptUtxos({
                    account,
                    requests,
                    ...(version && { version }),
                }),
            (output, { requests }) => checkDecryptUtxosOutput(requests, output)
        );
    }

    grantShieldedView: ((input: GrantShieldedViewInput) => Promise<TSPPGrantViewOutput>) | undefined;
    async #grantShieldedView(input: GrantShieldedViewInput): Promise<TSPPGrantViewOutput> {
        return await this.#callShieldedKeys(
            () => {
                if (!isRecord(input)) throw new WalletConfigError('Malformed grantView input');
                return {
                    durationSeconds: parseGrantViewDuration(input.durationSeconds),
                    version: parseShieldedKeysVersion(input.version),
                };
            },
            (feature, account, { durationSeconds, version }) =>
                feature.grantView({
                    account,
                    durationSeconds,
                    ...(version && { version }),
                }),
            checkGrantViewOutput
        );
    }

    async #callShieldedKeys<P extends { readonly version: ShieldedKeysVersion | undefined }, T>(
        parseInput: () => P,
        call: (
            feature: TSPPShieldedKeysFeature[typeof TSPPShieldedKeys],
            account: WalletAccount,
            parsed: P
        ) => Promise<unknown>,
        checkOutput: (output: unknown, parsed: P, expectedSignerPublicKey: Uint8Array) => T
    ): Promise<T> {
        try {
            const account = this.#account;
            const publicKey = this.#publicKey;
            if (!account || !publicKey) throw new WalletNotConnectedError();
            // The wallet and the output check use this copy, never the caller's objects.
            const parsed = parseInput();

            const resolved = getShieldedKeysFeature(this.#wallet.features);
            if (!resolved) throw new WalletConfigError('Wallet does not support tspp:shieldedKeys version 1.0.0');
            if (!account.features.includes(TSPPShieldedKeys)) {
                throw new WalletAccountError('Account does not support shielded keys');
            }
            const effectiveVersion = parsed.version ?? DEFAULT_SHIELDED_KEYS_VERSION;
            if (!resolved.supportedVersions.includes(effectiveVersion)) {
                throw new WalletConfigError(`Wallet does not support shielded keys version "${effectiveVersion}"`);
            }

            let output: unknown;
            try {
                output = await call(resolved.feature, account, parsed);
            } catch {
                throw new WalletShieldedKeysError('Wallet denied or failed the shielded keys request');
            }
            if (!this.#account) throw new WalletNotConnectedError();
            // Wallets may replace account objects on any change, so compare addresses.
            if (this.#account.address !== account.address) {
                throw new WalletAccountError('Wallet account changed during the shielded keys request');
            }
            return checkOutput(output, parsed, publicKey.toBytes());
        } catch (cause) {
            // Wallet errors can contain private data, so their message and cause are dropped.
            const error =
                cause instanceof WalletError ? cause : new WalletShieldedKeysError('Shielded keys request failed');
            this.emit('error', error);
            throw error;
        }
    }

    signIn: ((input?: SolanaSignInInput) => Promise<SolanaSignInOutput>) | undefined;
    async #signIn(input: SolanaSignInInput = {}): Promise<SolanaSignInOutput> {
        try {
            if (!(SolanaSignIn in this.#wallet.features)) throw new WalletConfigError();

            let output: SolanaSignInOutput | undefined;
            try {
                [output] = await this.#wallet.features[SolanaSignIn].signIn(input);
            } catch (error: any) {
                throw new WalletSignInError(error?.message, error);
            }

            if (!output) throw new WalletSignInError();
            this.#connected(output.account);
            return output;
        } catch (error: any) {
            this.emit('error', error);
            throw error;
        }
    }
}

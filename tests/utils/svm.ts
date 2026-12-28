import {
  FailedTransactionMetadata,
  LiteSVM,
  TransactionMetadata,
} from "litesvm";
import {
  address,
  getBase58Decoder,
  getBase58Encoder,
  getTransactionDecoder,
  lamports,
  type Address,
} from "@solana/kit";
import {
  AccountInfo,
  Connection,
  PublicKey,
  Signer,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import path from "path";
import { PRESALE_PROGRAM_ID } from "../../src";

const SIMULATED_LAST_VALID_BLOCK_HEIGHT = Number.MAX_SAFE_INTEGER;
const PRESALE_PROGRAM_PATH = path.resolve(
  __dirname,
  "../fixtures/presale.so"
);

function toAddress(pubkey: PublicKey): Address {
  return address(pubkey.toBase58());
}

export class SvmTransactionError extends Error {
  readonly logs: string[];

  constructor(message: string, logs: string[]) {
    super(message);
    this.name = "SvmTransactionError";
    this.logs = logs;
  }
}

function failedTransactionError(
  result: FailedTransactionMetadata
): SvmTransactionError {
  const logs = result.meta().logs();
  return new SvmTransactionError(
    `Transaction failed: ${result
      .err()
      .toString()}\nLogs:\n${logs.join("\n")}`,
    logs
  );
}

export function initializeSvm(): LiteSVM {
  const svm = new LiteSVM()
    .withBlockhashCheck(false)
    .withTransactionHistory(BigInt(0))
    .withNativeMints();
  svm.warpToSlot(BigInt(0));
  const clock = svm.getClock();
  clock.unixTimestamp = BigInt(Math.floor(Date.now() / 1000));
  svm.setClock(clock);

  svm.addProgramFromFile(
    toAddress(PRESALE_PROGRAM_ID),
    PRESALE_PROGRAM_PATH
  );

  return svm;
}

const svmByConnection = new WeakMap<object, LiteSVM>();

export function getSvm(connection: Connection): LiteSVM {
  const svm = svmByConnection.get(connection as object);
  if (!svm) {
    throw new Error("Connection is not backed by LiteSVM");
  }
  return svm;
}

export function warpToTimestamp(
  svm: LiteSVM,
  timestamp: number | bigint
): void {
  const clock = svm.getClock();
  clock.unixTimestamp = BigInt(timestamp);
  svm.setClock(clock);
}

function decodeFilterBytes(memcmp: {
  bytes: string;
  encoding?: "base58" | "base64";
}): Buffer {
  if (memcmp.encoding === "base64") {
    return Buffer.from(memcmp.bytes, "base64");
  }
  return Buffer.from(getBase58Encoder().encode(memcmp.bytes));
}

function toAccountInfo(account: {
  exists?: boolean;
  data?: ArrayLike<number>;
  executable?: boolean;
  lamports?: bigint;
  programAddress?: string;
}): AccountInfo<Buffer> | null {
  if (account.exists === false) {
    return null;
  }
  return {
    data: Buffer.from(account.data ?? []),
    executable: Boolean(account.executable),
    lamports: Number(account.lamports ?? BigInt(0)),
    owner: new PublicKey(account.programAddress!),
    rentEpoch: 0,
  };
}

export class LiteSvmConnection {
  readonly commitment = "confirmed";
  readonly rpcEndpoint = "litesvm";

  constructor(readonly svm: LiteSVM) {}

  private currentSlot(): number {
    return Number(this.svm.getClock().slot);
  }

  private getAccountInfoSync(pubkey: PublicKey): AccountInfo<Buffer> | null {
    return toAccountInfo(this.svm.getAccount(toAddress(pubkey)));
  }

  async getAccountInfo(
    pubkey: PublicKey
  ): Promise<AccountInfo<Buffer> | null> {
    return this.getAccountInfoSync(pubkey);
  }

  async getAccountInfoAndContext(pubkey: PublicKey) {
    return {
      context: { slot: this.currentSlot() },
      value: this.getAccountInfoSync(pubkey),
    };
  }

  async getMultipleAccountsInfo(
    pubkeys: PublicKey[]
  ): Promise<(AccountInfo<Buffer> | null)[]> {
    return pubkeys.map((pubkey) => this.getAccountInfoSync(pubkey));
  }

  async getMultipleAccountsInfoAndContext(pubkeys: PublicKey[]) {
    return {
      context: { slot: this.currentSlot() },
      value: pubkeys.map((pubkey) => this.getAccountInfoSync(pubkey)),
    };
  }

  async getProgramAccounts(
    programId: PublicKey,
    config?: { filters?: any[]; dataSlice?: any }
  ) {
    const filters = config?.filters ?? [];
    return this.svm
      .getProgramAccounts(toAddress(programId))
      .map((account) => ({
        pubkey: new PublicKey(account.address),
        account: toAccountInfo(account)!,
      }))
      .filter(({ account }) =>
        filters.every((filter) => {
          if ("dataSize" in filter) {
            return account.data.length === filter.dataSize;
          }
          if ("memcmp" in filter) {
            const expected = decodeFilterBytes(filter.memcmp);
            const offset = filter.memcmp.offset;
            if (account.data.length < offset + expected.length) {
              return false;
            }
            return account.data
              .subarray(offset, offset + expected.length)
              .equals(expected);
          }
          return false;
        })
      );
  }

  async getSlot(): Promise<number> {
    return this.currentSlot();
  }

  async getBlockHeight(): Promise<number> {
    return this.currentSlot();
  }

  async getBlockTime(): Promise<number> {
    return Number(this.svm.getClock().unixTimestamp);
  }

  async getLatestBlockhash() {
    return {
      blockhash: this.svm.latestBlockhash(),
      lastValidBlockHeight: SIMULATED_LAST_VALID_BLOCK_HEIGHT,
    };
  }

  async getMinimumBalanceForRentExemption(dataLength: number): Promise<number> {
    return Number(this.svm.minimumBalanceForRentExemption(BigInt(dataLength)));
  }

  async getBalance(pubkey: PublicKey): Promise<number> {
    return Number(this.svm.getBalance(toAddress(pubkey)) ?? BigInt(0));
  }

  private sendSerialized(wire: Uint8Array): string {
    const result = this.svm.sendTransaction(
      getTransactionDecoder().decode(wire)
    );
    if (result instanceof FailedTransactionMetadata) {
      throw failedTransactionError(result);
    }
    return getBase58Decoder().decode(result.signature());
  }

  private prepareAndSign(
    transaction: Transaction | VersionedTransaction,
    signers: Signer[]
  ): Uint8Array {
    if ("version" in transaction) {
      if (signers.length > 0) {
        transaction.sign(signers as any);
      }
      return transaction.serialize();
    }

    if (!transaction.feePayer) {
      transaction.feePayer = signers[0]?.publicKey ?? PublicKey.default;
    }
    if (!transaction.recentBlockhash) {
      transaction.recentBlockhash = this.svm.latestBlockhash();
    }
    if (signers.length > 0) {
      transaction.sign(...(signers as any));
    }
    return transaction.serialize();
  }

  async sendTransaction(
    transaction: Transaction | VersionedTransaction,
    signers: Signer[] = []
  ): Promise<string> {
    return this.sendSerialized(this.prepareAndSign(transaction, signers));
  }

  async sendRawTransaction(
    rawTransaction: Buffer | Uint8Array | number[]
  ): Promise<string> {
    const wire =
      rawTransaction instanceof Uint8Array
        ? rawTransaction
        : Uint8Array.from(rawTransaction);
    return this.sendSerialized(wire);
  }

  async confirmTransaction() {
    return {
      context: { slot: this.currentSlot() },
      value: { err: null },
    };
  }

  async requestAirdrop(pubkey: PublicKey, lamportsAmount: number) {
    const result = this.svm.airdrop(
      toAddress(pubkey),
      lamports(BigInt(lamportsAmount))
    );
    if (result instanceof FailedTransactionMetadata) {
      throw failedTransactionError(result);
    }
    if (result) {
      return getBase58Decoder().decode(result.signature());
    }
    return "";
  }

  async simulateTransaction(
    transaction: Transaction | VersionedTransaction,
    signersOrConfig: Signer[] | unknown = []
  ) {
    const signers = Array.isArray(signersOrConfig) ? signersOrConfig : [];
    const wire = this.prepareAndSign(transaction, signers);
    const result = this.svm.simulateTransaction(
      getTransactionDecoder().decode(wire)
    );
    if (result instanceof FailedTransactionMetadata) {
      throw failedTransactionError(result);
    }
    const meta: TransactionMetadata = result.meta();
    return {
      context: { slot: this.currentSlot() },
      value: {
        err: null,
        logs: meta.logs(),
        unitsConsumed: Number(meta.computeUnitsConsumed()),
        accounts: null,
      },
    };
  }
}

export function createLiteSvmConnection(svm: LiteSVM): Connection {
  const connection = new LiteSvmConnection(svm);
  svmByConnection.set(connection, svm);
  return connection as unknown as Connection;
}

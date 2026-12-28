import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import {
  address,
  getBase58Decoder,
  getTransactionDecoder,
  lamports,
} from "@solana/kit";
import {
  AccountInfo,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import path from "path";
import { Program } from "@coral-xyz/anchor";
import { PRESALE_PROGRAM_ID, type PresaleProgram } from "../../src";
import PresaleIDL from "../../src/idl/presale.json";
import type { Presale as PresaleTypes } from "../../src/idl/presale";

const PRESALE_PROGRAM_PATH = path.resolve(
  __dirname,
  "../fixtures/presale.so"
);

function toAddress(pubkey: PublicKey) {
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

export function airdrop(
  svm: LiteSVM,
  pubkey: PublicKey,
  lamportsAmount: number
) {
  const result = svm.airdrop(
    toAddress(pubkey),
    lamports(BigInt(lamportsAmount))
  );
  if (result instanceof FailedTransactionMetadata) {
    throw failedTransactionError(result);
  }
}

export function warpToTimestamp(
  svm: LiteSVM,
  timestamp: number | bigint
) {
  const clock = svm.getClock();
  clock.unixTimestamp = BigInt(timestamp);
  svm.setClock(clock);
}

export function getSvmTimestamp(svm: LiteSVM): number {
  return Number(svm.getClock().unixTimestamp);
}

export function setAccount(
  svm: LiteSVM,
  pubkey: PublicKey,
  data: Uint8Array,
  owner: PublicKey
) {
  svm.setAccount({
    address: toAddress(pubkey),
    data,
    executable: false,
    lamports: lamports(
      svm.minimumBalanceForRentExemption(BigInt(data.length))
    ),
    programAddress: toAddress(owner),
    space: BigInt(data.length),
  });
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

export function fetchAccountInfo(
  svm: LiteSVM,
  pubkey: PublicKey
): AccountInfo<Buffer> | null {
  return toAccountInfo(svm.getAccount(toAddress(pubkey)));
}

export function sendTransaction(
  svm: LiteSVM,
  transaction: Transaction,
  signers: Keypair[] = []
): string {
  if (!transaction.feePayer) {
    transaction.feePayer = signers[0]?.publicKey ?? PublicKey.default;
  }
  if (!transaction.recentBlockhash) {
    transaction.recentBlockhash = svm.latestBlockhash();
  }
  if (signers.length > 0) {
    transaction.sign(...signers);
  }
  const result = svm.sendTransaction(
    getTransactionDecoder().decode(transaction.serialize())
  );
  if (result instanceof FailedTransactionMetadata) {
    throw failedTransactionError(result);
  }
  return getBase58Decoder().decode(result.signature());
}

export function sendInstructions(
  svm: LiteSVM,
  instructions: TransactionInstruction[],
  feePayer: PublicKey,
  signers: Keypair[] = []
): string {
  const transaction = new Transaction({
    feePayer,
    recentBlockhash: svm.latestBlockhash(),
  }).add(...instructions);
  return sendTransaction(svm, transaction, signers);
}

export function createPresaleProgram(svm: LiteSVM): PresaleProgram {
  const readOnlyConnection = {
    getAccountInfo: async (pubkey: PublicKey) =>
      fetchAccountInfo(svm, pubkey),
    getAccountInfoAndContext: async (pubkey: PublicKey) => ({
      context: { slot: Number(svm.getClock().slot) },
      value: fetchAccountInfo(svm, pubkey),
    }),
    getMultipleAccountsInfo: async (pubkeys: PublicKey[]) =>
      pubkeys.map((pubkey) => fetchAccountInfo(svm, pubkey)),
    getMultipleAccountsInfoAndContext: async (pubkeys: PublicKey[]) => ({
      context: { slot: Number(svm.getClock().slot) },
      value: pubkeys.map((pubkey) => fetchAccountInfo(svm, pubkey)),
    }),
  };
  return new Program<PresaleTypes>(
    {
      ...PresaleIDL,
      address: PRESALE_PROGRAM_ID.toBase58(),
    } as PresaleTypes,
    { connection: readOnlyConnection } as any
  ) as PresaleProgram;
}

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  MINT_SIZE,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  unpackMint,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import Decimal from "decimal.js";
import { expect } from "chai";
import { LiteSVM } from "litesvm";
import {
  createInitializeFcfsPresaleIx,
  createInitializeFixedPricePresaleArgsIx,
  ILockedVestingArgs,
  Rounding,
  uiPriceToQPrice,
  UnsoldTokenAction,
  WhitelistMode,
} from "../src";
import {
  airdrop,
  createPresaleProgram,
  fetchAccountInfo,
  getSvmTimestamp,
  initializeSvm,
  sendInstructions,
} from "./utils";

async function setupMint(
  svm: LiteSVM,
  userKeypair: Keypair
): Promise<PublicKey> {
  const mintKeypair = Keypair.generate();
  const minRentLamports = Number(
    svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE))
  );
  const userMintAta = getAssociatedTokenAddressSync(
    mintKeypair.publicKey,
    userKeypair.publicKey
  );
  const instructions = [
    SystemProgram.createAccount({
      fromPubkey: userKeypair.publicKey,
      newAccountPubkey: mintKeypair.publicKey,
      space: MINT_SIZE,
      lamports: minRentLamports,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(
      mintKeypair.publicKey,
      9,
      userKeypair.publicKey,
      null,
      TOKEN_PROGRAM_ID
    ),
    createAssociatedTokenAccountIdempotentInstruction(
      userKeypair.publicKey,
      userMintAta,
      userKeypair.publicKey,
      mintKeypair.publicKey
    ),
    createMintToInstruction(
      mintKeypair.publicKey,
      userMintAta,
      userKeypair.publicKey,
      BigInt(1_000_000) * BigInt(LAMPORTS_PER_SOL),
      [],
      TOKEN_PROGRAM_ID
    ),
  ];
  sendInstructions(svm, instructions, userKeypair.publicKey, [
    userKeypair,
    mintKeypair,
  ]);
  return mintKeypair.publicKey;
}

function expectDeprecatedInstruction(
  svm: LiteSVM,
  instruction: TransactionInstruction,
  userKeypair: Keypair
) {
  let error: unknown;
  try {
    sendInstructions(svm, [instruction], userKeypair.publicKey, [
      userKeypair,
    ]);
  } catch (e) {
    error = e;
  }
  expect(error, "expected transaction to fail").to.not.be.undefined;
  const message = String((error as Error)?.message ?? error);
  expect(message).to.include("DeprecatedInstruction");
  expect(message).to.include("Error Number: 6045");
  expect(message).to.include("Instruction is deprecated");
}

describe("Deprecated initialize instructions", () => {
  let svm: LiteSVM;
  let userKeypair: Keypair;
  let baseMint: PublicKey;

  const lockedVestingArgs: ILockedVestingArgs = {
    immediateReleaseBps: new BN(0),
    lockDuration: new BN(0),
    vestDuration: new BN(0),
    immediateReleaseTimestamp: new BN(0),
  };

  beforeEach(async () => {
    svm = initializeSvm();
    userKeypair = Keypair.generate();
    airdrop(svm, userKeypair.publicKey, 100e9);
    baseMint = await setupMint(svm, userKeypair);
  });

  it("initialize_fixed_price_presale_args returns DeprecatedInstruction", async () => {
    const program = createPresaleProgram(svm);
    const baseMintAccount = fetchAccountInfo(svm, baseMint)!;
    const quoteMintAccount = fetchAccountInfo(svm, NATIVE_MINT)!;
    const baseDecimals = unpackMint(
      baseMint,
      baseMintAccount,
      baseMintAccount.owner
    ).decimals;
    const quoteDecimals = unpackMint(
      NATIVE_MINT,
      quoteMintAccount,
      quoteMintAccount.owner
    ).decimals;
    const qPrice = uiPriceToQPrice(
      new Decimal(0.01).toNumber(),
      baseDecimals,
      quoteDecimals,
      Rounding.Up
    );

    const instruction = await createInitializeFixedPricePresaleArgsIx({
      program,
      baseMintPubkey: baseMint,
      quoteMintPubkey: NATIVE_MINT,
      basePubkey: userKeypair.publicKey,
      ownerPubkey: userKeypair.publicKey,
      feePayerPubkey: userKeypair.publicKey,
      qPrice,
      disableWithdraw: false,
    });

    expectDeprecatedInstruction(svm, instruction, userKeypair);
  });

  it("initialize_presale returns DeprecatedInstruction", async () => {
    const program = createPresaleProgram(svm);
    const now = getSvmTimestamp(svm);
    const instruction = await createInitializeFcfsPresaleIx({
      program,
      presaleArgs: {
        presaleMinimumCap: new BN(LAMPORTS_PER_SOL),
        presaleMaximumCap: new BN(10 * LAMPORTS_PER_SOL),
        presaleStartTime: new BN(now),
        presaleEndTime: new BN(now + 60),
        whitelistMode: WhitelistMode.PermissionWithMerkleProof,
        unsoldTokenAction: UnsoldTokenAction.Refund,
        disableEarlierPresaleEndOnceCapReached: false,
      },
      lockedVestingArgs,
      basePubkey: userKeypair.publicKey,
      baseMintPubkey: baseMint,
      quoteMintPubkey: NATIVE_MINT,
      creatorPubkey: userKeypair.publicKey,
      feePayerPubkey: userKeypair.publicKey,
      presaleRegistries: [
        {
          buyerMinimumDepositCap: new BN(1),
          buyerMaximumDepositCap: new BN(10 * LAMPORTS_PER_SOL),
          presaleSupply: new BN(500_000).mul(new BN(LAMPORTS_PER_SOL)),
          depositFeeBps: new BN(10),
        },
      ],
    });

    expectDeprecatedInstruction(svm, instruction, userKeypair);
  });
});

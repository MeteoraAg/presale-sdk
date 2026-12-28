import {
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  MINT_SIZE,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import BN from "bn.js";
import Decimal from "decimal.js";
import { expect } from "chai";
import {
  ILockedVestingArgs,
  Presale,
  Rounding,
  UnsoldTokenAction,
  WhitelistMode,
} from "../src";
import {
  createLiteSvmConnection,
  initializeSvm,
  presaleProgramId,
} from "./utils";

async function setupMint(
  connection: Connection,
  userKeypair: Keypair
): Promise<PublicKey> {
  const mintKeypair = Keypair.generate();
  const minRentLamports = await connection.getMinimumBalanceForRentExemption(
    MINT_SIZE,
    connection.commitment
  );
  const userMintAta = getAssociatedTokenAddressSync(
    mintKeypair.publicKey,
    userKeypair.publicKey
  );
  const latestBlockhash = await connection.getLatestBlockhash(
    connection.commitment
  );
  const tx = new Transaction({
    ...latestBlockhash,
    feePayer: userKeypair.publicKey,
  }).add(
    SystemProgram.createAccount({
      fromPubkey: userKeypair.publicKey,
      newAccountPubkey: mintKeypair.publicKey,
      space: MINT_SIZE,
      lamports: Number(minRentLamports.toString()),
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
    )
  );
  tx.sign(userKeypair, mintKeypair);
  const txSig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(txSig, connection.commitment);
  return mintKeypair.publicKey;
}

async function expectDeprecatedTransaction(
  connection: Connection,
  tx: Transaction,
  signers: Keypair[]
) {
  tx.sign(...signers);
  let error: unknown;
  try {
    const txSig = await connection.sendRawTransaction(tx.serialize());
    await connection.confirmTransaction(txSig, connection.commitment);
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
  let connection: Connection;
  let userKeypair: Keypair;
  let baseMint: PublicKey;

  const lockedVestingArgs: ILockedVestingArgs = {
    immediateReleaseBps: new BN(0),
    lockDuration: new BN(0),
    vestDuration: new BN(0),
    immediateReleaseTimestamp: new BN(0),
  };

  beforeEach(async () => {
    connection = createLiteSvmConnection(initializeSvm());
    userKeypair = Keypair.generate();
    const txSig = await connection.requestAirdrop(
      userKeypair.publicKey,
      100e9
    );
    await connection.confirmTransaction(txSig, connection.commitment);
    baseMint = await setupMint(connection, userKeypair);
  });

  it("initialize_fixed_price_presale_args returns DeprecatedInstruction", async () => {
    const now = Math.floor(Date.now() / 1000);
    const tx = await Presale.createFixedPricePresale(
      connection,
      presaleProgramId,
      {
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
            buyerMinimumDepositCap: new BN(LAMPORTS_PER_SOL),
            buyerMaximumDepositCap: new BN(10 * LAMPORTS_PER_SOL),
            presaleSupply: new BN(500_000).mul(new BN(LAMPORTS_PER_SOL)),
            depositFeeBps: new BN(10),
          },
        ],
      },
      {
        price: new Decimal(0.01),
        disableWithdraw: false,
        rounding: Rounding.Up,
      },
      false
    );

    await expectDeprecatedTransaction(connection, tx, [userKeypair]);
  });

  it("initialize_presale returns DeprecatedInstruction", async () => {
    const now = Math.floor(Date.now() / 1000);
    const tx = await Presale.createFcfsPresale(
      connection,
      presaleProgramId,
      {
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
      },
      false
    );

    await expectDeprecatedTransaction(connection, tx, [userKeypair]);
  });
});

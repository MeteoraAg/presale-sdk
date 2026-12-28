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
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";
import BN from "bn.js";
import Decimal from "decimal.js";
import { LiteSVM } from "litesvm";
import { WhitelistedWallet } from "../libs/merkle_tree";
import { ILockedVestingArgs, Rounding } from "../src";
import {
  airdrop,
  claim,
  closeEscrow,
  createEscrowWithProof,
  deposit,
  initializeMerkleRootConfigs,
  initializeSvm,
  initPermissionedMerkleTreeFixedPricePresale,
  loadPresale,
  performUnsoldBaseTokenAction,
  sendInstructions,
  waitUntilTimestamp,
  withdraw,
} from "./utils";

describe("Full Flow Tests", () => {
  let svm: LiteSVM;
  let userKeypair: Keypair;
  let tokenMint: PublicKey;

  const baseDecimals = 9;

  beforeEach(async () => {
    svm = initializeSvm();
    userKeypair = Keypair.generate();
    airdrop(svm, userKeypair.publicKey, 100e9);

    const mintKeypair = Keypair.generate();
    tokenMint = mintKeypair.publicKey;

    const minRentLamports = Number(
      svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE))
    );

    const createMintAccountIx = SystemProgram.createAccount({
      fromPubkey: userKeypair.publicKey,
      newAccountPubkey: mintKeypair.publicKey,
      space: MINT_SIZE,
      lamports: minRentLamports,
      programId: TOKEN_PROGRAM_ID,
    });

    const initializeMintIx = createInitializeMint2Instruction(
      mintKeypair.publicKey,
      baseDecimals,
      userKeypair.publicKey,
      null,
      TOKEN_PROGRAM_ID
    );

    const userMintAta = getAssociatedTokenAddressSync(
      tokenMint,
      userKeypair.publicKey
    );

    const createUserMintAtaIx =
      await createAssociatedTokenAccountIdempotentInstruction(
        userKeypair.publicKey,
        userMintAta,
        userKeypair.publicKey,
        tokenMint
      );

    const mintToIx = await createMintToInstruction(
      tokenMint,
      userMintAta,
      userKeypair.publicKey,
      BigInt(1_000_000) * BigInt(LAMPORTS_PER_SOL),
      [],
      TOKEN_PROGRAM_ID
    );

    sendInstructions(
      svm,
      [createMintAccountIx, initializeMintIx, createUserMintAtaIx, mintToIx],
      userKeypair.publicKey,
      [userKeypair, mintKeypair]
    );
  });

  describe("Fixed price permissioned presale (merkle tree)", () => {
    it("full flow succeeds", async () => {
      // Timings
      const presaleStartTime = new Date().getTime() / 1000;
      const presaleEndTime = presaleStartTime + 60; // 60 seconds duration
      const lockedVestingArgs: ILockedVestingArgs = {
        immediateReleaseBps: new BN(9000),
        vestDuration: new BN(5),
        lockDuration: new BN(0),
        immediateReleaseTimestamp: new BN(presaleEndTime),
      };

      // Pricing
      const uiPrice = new Decimal(0.01); // 0.01 SOL per token
      const priceRounding = Rounding.Up;
      const depositFeeBps = new BN(10); // 0.1% deposit fee

      // Presale supply and caps
      const presaleSupply = new BN(500_000).mul(new BN(LAMPORTS_PER_SOL)); // 500,000 tokens
      const presaleMinimumCap = new BN(1).mul(new BN(LAMPORTS_PER_SOL));
      const presaleMaximumCap = new BN(10).mul(new BN(LAMPORTS_PER_SOL));

      // Whitelist
      const whitelistWallets: WhitelistedWallet[] = [
        {
          account: userKeypair.publicKey,
          depositCap: presaleMaximumCap,
          registryIndex: new BN(0),
        },
      ];

      const presaleAddress = await initPermissionedMerkleTreeFixedPricePresale(
        svm,
        presaleMinimumCap,
        presaleMaximumCap,
        new BN(presaleStartTime),
        new BN(presaleEndTime),
        lockedVestingArgs,
        userKeypair,
        tokenMint,
        NATIVE_MINT,
        uiPrice,
        priceRounding,
        presaleSupply,
        depositFeeBps
      );

      console.log("Presale Address:", presaleAddress.toBase58());

      const presale = loadPresale(svm, presaleAddress);

      await initializeMerkleRootConfigs(
        svm,
        presale,
        whitelistWallets,
        userKeypair
      );

      await waitUntilTimestamp(
        svm,
        presale.presaleAccount.presaleStartTime.toNumber()
      );

      console.log("Presale started, create escrow...");

      const escrowAddress = await createEscrowWithProof(
        svm,
        presale,
        presaleAddress,
        userKeypair,
        whitelistWallets
      );

      console.log("Escrow Address:", escrowAddress.toBase58());

      await deposit(
        presale,
        userKeypair,
        presale.presaleAccount.presaleMaximumCap.divn(2),
        svm
      );

      await withdraw(
        presale,
        userKeypair,
        presale.presaleAccount.presaleMaximumCap.divn(4),
        svm
      );

      console.log("Deposit with max cap");

      await deposit(
        presale,
        userKeypair,
        presale.presaleAccount.presaleMaximumCap,
        svm
      );

      await waitUntilTimestamp(
        svm,
        presale.presaleAccount.presaleEndTime.toNumber()
      );

      await performUnsoldBaseTokenAction(presale, userKeypair, svm);

      await claim(presale, userKeypair, svm);

      await waitUntilTimestamp(
        svm,
        presale.presaleAccount.vestingEndTime.toNumber()
      );

      await claim(presale, userKeypair, svm);

      await closeEscrow(presale, userKeypair, svm);
    }).timeout(1000 * 120); // 2 minutes timeout
  });
});

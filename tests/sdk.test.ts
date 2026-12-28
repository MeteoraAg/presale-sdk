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
import { expect } from "chai";
import Decimal from "decimal.js";
import { LiteSVM } from "litesvm";
import { WhitelistedWallet } from "../libs/merkle_tree";
import { ILockedVestingArgs, Rounding } from "../src";
import {
  airdrop,
  createEscrowWithProof,
  deposit,
  fetchEscrowWrapper,
  getSvmTimestamp,
  initializeMerkleRootConfigs,
  initializeSvm,
  initPermissionedMerkleTreeFixedPricePresale,
  loadPresale,
  sendInstructions,
  waitUntilTimestamp,
} from "./utils";

describe("SDK test", () => {
  let svm: LiteSVM;
  let userKeypair: Keypair;
  let tokenMint: PublicKey;

  const baseDecimals = 9;

  before(async () => {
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

  // TODO: test each functions in the SDK

  describe("Pending claimable", () => {
    let escrowAddress: PublicKey;
    let presaleAddress: PublicKey;

    before(async () => {
      // Timings
      const presaleStartTime = new Date().getTime() / 1000;
      const presaleEndTime = presaleStartTime + 60; // 60 seconds duration
      const lockedVestingArgs: ILockedVestingArgs = {
        immediateReleaseBps: new BN(0),
        vestDuration: new BN(0),
        lockDuration: new BN(5), // 5 seconds lock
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

      presaleAddress = await initPermissionedMerkleTreeFixedPricePresale(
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

      escrowAddress = await createEscrowWithProof(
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
        presale.presaleAccount.presaleMaximumCap,
        svm
      );

      await waitUntilTimestamp(
        svm,
        presale.presaleAccount.presaleEndTime.toNumber()
      );
    });

    it("Calculate pending claimable amount correctly", async () => {
      const presale = loadPresale(svm, presaleAddress);

      const escrow = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
      if (!escrow) {
        throw new Error("Escrow account not found");
      }

      let timestamp = getSvmTimestamp(svm);

      let claimableAmount = escrow.getPendingClaimableRawAmount(
        presale.getParsedPresale(),
        timestamp
      );

      expect(claimableAmount.eq(new BN(0))).to.be.true;

      console.log("Waiting for lock period to end...");
      await waitUntilTimestamp(
        svm,
        presale.presaleAccount.vestingStartTime.toNumber() + 1
      );

      timestamp = getSvmTimestamp(svm);

      claimableAmount = escrow.getPendingClaimableRawAmount(
        presale.getParsedPresale(),
        timestamp
      );

      console.log(
        "Claimable amount after lock period:",
        claimableAmount.toString()
      );
      expect(claimableAmount.gt(new BN(0))).to.be.true;
    }).timeout(1000 * 120); // 2 minutes timeout
  });
});

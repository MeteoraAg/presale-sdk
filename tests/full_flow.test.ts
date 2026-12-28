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
import { WhitelistedWallet } from "../libs/merkle_tree";
import { ILockedVestingArgs, Presale, Rounding } from "../src";
import {
  claim,
  closeEscrow,
  createEscrowWithProof,
  createLiteSvmConnection,
  deposit,
  initializeMerkleRootConfigs,
  initializeSvm,
  initPermissionedMerkleTreeFixedPricePresale,
  performUnsoldBaseTokenAction,
  presaleProgramId,
  waitUntilTimestamp,
  withdraw,
} from "./utils";

describe("Full Flow Tests", () => {
  let connection: Connection;
  let userKeypair: Keypair;
  let tokenMint: PublicKey;

  const baseDecimals = 9;

  beforeEach(async () => {
    connection = createLiteSvmConnection(initializeSvm());
    userKeypair = Keypair.generate();
    let txSig = await connection.requestAirdrop(userKeypair.publicKey, 100e9);
    await connection.confirmTransaction(txSig, connection.commitment);

    const mintKeypair = Keypair.generate();
    tokenMint = mintKeypair.publicKey;

    const minRentLamports = await connection.getMinimumBalanceForRentExemption(
      MINT_SIZE,
      connection.commitment
    );

    const createMintAccountIx = SystemProgram.createAccount({
      fromPubkey: userKeypair.publicKey,
      newAccountPubkey: mintKeypair.publicKey,
      space: MINT_SIZE,
      lamports: Number(minRentLamports.toString()),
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

    let latestBlockhash = await connection.getLatestBlockhash(
      connection.commitment
    );

    let tx = new Transaction({
      ...latestBlockhash,
      feePayer: userKeypair.publicKey,
    }).add(
      createMintAccountIx,
      initializeMintIx,
      createUserMintAtaIx,
      mintToIx
    );
    tx.sign(userKeypair, mintKeypair);

    txSig = await connection.sendRawTransaction(tx.serialize());
    await connection.confirmTransaction(txSig, connection.commitment);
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
        connection,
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

      const presale = await Presale.create(
        connection,
        presaleAddress,
        presaleProgramId
      );

      await initializeMerkleRootConfigs(
        connection,
        presale,
        whitelistWallets,
        userKeypair
      );

      await waitUntilTimestamp(
        connection,
        presale.presaleAccount.presaleStartTime.toNumber()
      );

      console.log("Presale started, create escrow...");

      const escrowAddress = await createEscrowWithProof(
        connection,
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
        connection
      );

      await withdraw(
        presale,
        userKeypair,
        presale.presaleAccount.presaleMaximumCap.divn(4),
        connection
      );

      console.log("Deposit with max cap");

      await deposit(
        presale,
        userKeypair,
        presale.presaleAccount.presaleMaximumCap,
        connection
      );

      await waitUntilTimestamp(
        connection,
        presale.presaleAccount.presaleEndTime.toNumber()
      );

      await performUnsoldBaseTokenAction(presale, userKeypair, connection);

      await claim(presale, userKeypair, connection);

      await waitUntilTimestamp(
        connection,
        presale.presaleAccount.vestingEndTime.toNumber()
      );

      await claim(presale, userKeypair, connection);

      await closeEscrow(presale, userKeypair, connection);
    }).timeout(1000 * 120); // 2 minutes timeout
  });
});

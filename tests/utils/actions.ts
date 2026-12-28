import { Keypair, PublicKey } from "@solana/web3.js";
import {
  calculateDepositFeeIncludedAmount,
  calculateMinimumQuoteAmountForBaseLamport,
  createClaimIx,
  createCloseEscrowIx,
  createDepositIx,
  createMerkleRootConfigIx,
  createPerformUnsoldBaseTokenActionIx,
  createPermissionedEscrowWithMerkleProofIx,
  createWithdrawIx,
  deriveEscrow,
  deriveMerkleRootConfig,
  derivePresale,
  derivePresaleAuthority,
  derivePresaleVault,
  deriveQuoteTokenVault,
  ILockedVestingArgs,
  Presale,
  PresaleAccount,
  PresaleProgram,
  Rounding,
  TransferHookAccountInfo,
  uiPriceToQPrice,
  UnsoldTokenAction,
  WhitelistMode,
} from "../../src";
import BN from "bn.js";
import { expect } from "chai";
import {
  AccountLayout,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  unpackAccount,
  unpackMint,
} from "@solana/spl-token";
import { BalanceTree, WhitelistedWallet } from "../../libs/merkle_tree";
import Decimal from "decimal.js";
import { LiteSVM } from "litesvm";
import { EscrowAccount } from "../../src/type";
import { EscrowWrapper } from "../../src/accounts/escrow_wrapper";
import {
  createPresaleProgram,
  fetchAccountInfo,
  getSvmTimestamp,
  sendInstructions,
  setAccount,
  warpToTimestamp,
} from "./svm";

export const presaleProgramId = new PublicKey(
  "presSVxnf9UU8jMxhgSMqaRwNiT36qeBdNeTRKjTdbj"
);

function emptyTransferHookInfo(): TransferHookAccountInfo {
  return {
    slices: [],
    extraAccountMetas: [],
  };
}

export function fetchPresaleAccount(
  svm: LiteSVM,
  program: PresaleProgram,
  presaleAddress: PublicKey
): PresaleAccount {
  const accountInfo = fetchAccountInfo(svm, presaleAddress);
  if (!accountInfo) {
    throw new Error("Presale account not found");
  }
  return program.coder.accounts.decode("presale", accountInfo.data);
}

export function refetchPresale(svm: LiteSVM, presale: Presale) {
  presale.presaleAccount = fetchPresaleAccount(
    svm,
    presale.program,
    presale.presaleAddress
  );
}

export function fetchEscrowWrapper(
  svm: LiteSVM,
  presale: Presale,
  owner: PublicKey,
  registryIndex = new BN(0)
): EscrowWrapper | null {
  const escrowAddress = deriveEscrow(
    presale.presaleAddress,
    owner,
    registryIndex,
    presale.program.programId
  );
  const accountInfo = fetchAccountInfo(svm, escrowAddress);
  if (!accountInfo) {
    return null;
  }
  const escrowAccount: EscrowAccount = presale.program.coder.accounts.decode(
    "escrow",
    accountInfo.data
  );
  return new EscrowWrapper(
    escrowAccount,
    presale.presaleAccount,
    presale.baseMint.decimals,
    presale.quoteMint.decimals
  );
}

export function loadPresale(
  svm: LiteSVM,
  presaleAddress: PublicKey,
  program?: PresaleProgram
): Presale {
  const presaleProgram = program ?? createPresaleProgram(svm);
  const presaleAccount = fetchPresaleAccount(
    svm,
    presaleProgram,
    presaleAddress
  );
  const baseMintAccountInfo = fetchAccountInfo(svm, presaleAccount.baseMint);
  const quoteMintAccountInfo = fetchAccountInfo(svm, presaleAccount.quoteMint);
  if (!baseMintAccountInfo || !quoteMintAccountInfo) {
    throw new Error("Mint account not found");
  }
  const baseMint = unpackMint(
    presaleAccount.baseMint,
    baseMintAccountInfo,
    baseMintAccountInfo.owner
  );
  const quoteMint = unpackMint(
    presaleAccount.quoteMint,
    quoteMintAccountInfo,
    quoteMintAccountInfo.owner
  );
  return new Presale(
    presaleProgram,
    presaleAddress,
    presaleAccount,
    baseMint,
    quoteMint,
    emptyTransferHookInfo(),
    emptyTransferHookInfo(),
    false
  );
}

export async function closeEscrow(
  presale: Presale,
  userKeypair: Keypair,
  svm: LiteSVM,
  registryIndex?: BN
) {
  refetchPresale(svm, presale);
  const index = registryIndex ?? new BN(0);
  const closeEscrowIx = await createCloseEscrowIx({
    presaleProgram: presale.program,
    presaleAddress: presale.presaleAddress,
    owner: userKeypair.publicKey,
    registryIndex: index,
  });

  const txSig = sendInstructions(svm, [closeEscrowIx], userKeypair.publicKey, [
    userKeypair,
  ]);
  console.log("Close Escrow Tx Sig:", txSig);
  console.log("Close escrow successful!");

  const escrowAddress = deriveEscrow(
    presale.presaleAddress,
    userKeypair.publicKey,
    index,
    presale.program.programId
  );
  expect(fetchAccountInfo(svm, escrowAddress)).to.be.null;
}

export async function claim(
  presale: Presale,
  userKeypair: Keypair,
  svm: LiteSVM
) {
  refetchPresale(svm, presale);

  const userBaseTokenAddress = getAssociatedTokenAddressSync(
    presale.presaleAccount.baseMint,
    userKeypair.publicKey
  );

  const beforeUserBaseTokenAccount = fetchAccountInfo(
    svm,
    userBaseTokenAddress
  );

  let escrowState = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowState) {
    throw new Error("Escrow account not found");
  }

  const pendingClaimableAmount = escrowState.getPendingClaimableRawAmount(
    presale.getParsedPresale(),
    getSvmTimestamp(svm)
  );

  const claimIxs = await createClaimIx({
    presaleProgram: presale.program,
    presaleAddress: presale.presaleAddress,
    presaleAccount: presale.presaleAccount,
    owner: userKeypair.publicKey,
    transferHookAccountInfo: emptyTransferHookInfo(),
    registryIndex: new BN(0),
  });

  const txSig = sendInstructions(svm, claimIxs, userKeypair.publicKey, [
    userKeypair,
  ]);
  console.log("Claim Tx Sig:", txSig);
  console.log("Claim successful!");

  const afterUserBaseTokenAccount = fetchAccountInfo(
    svm,
    userBaseTokenAddress
  );

  const beforeTokenAccount = unpackAccount(userBaseTokenAddress, {
    ...beforeUserBaseTokenAccount!,
    data: Buffer.from(beforeUserBaseTokenAccount!.data),
  });

  const afterTokenAccount = unpackAccount(userBaseTokenAddress, {
    ...afterUserBaseTokenAccount!,
    data: Buffer.from(afterUserBaseTokenAccount!.data),
  });

  const beforeClaimAmount = escrowState.getClaimedRawAmount();

  refetchPresale(svm, presale);
  escrowState = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowState) {
    throw new Error("Escrow account not found");
  }

  const afterClaimAmount = escrowState.getClaimedRawAmount();

  const claimedAmountRecorded = afterClaimAmount.sub(beforeClaimAmount);
  const actualClaimAmount = new BN(afterTokenAccount.amount.toString()).sub(
    new BN(beforeTokenAccount.amount.toString())
  );

  expect(claimedAmountRecorded.eq(actualClaimAmount)).to.be.true;
  console.log("Claimed Amount:", actualClaimAmount.toString());
  console.log("Pending Claimable Amount:", pendingClaimableAmount.toString());
  expect(actualClaimAmount.gte(pendingClaimableAmount)).to.be.true;
}

export async function performUnsoldBaseTokenAction(
  presale: Presale,
  user: Keypair,
  svm: LiteSVM
) {
  refetchPresale(svm, presale);

  const performUnsoldBaseTokenActionIxs =
    await createPerformUnsoldBaseTokenActionIx({
      presaleProgram: presale.program,
      presaleAddress: presale.presaleAddress,
      presaleAccount: presale.presaleAccount,
      transferHookAccountInfo: emptyTransferHookInfo(),
      creator: presale.presaleAccount.owner,
    });

  sendInstructions(
    svm,
    performUnsoldBaseTokenActionIxs,
    user.publicKey,
    [user]
  );
  console.log("Perform unsold base token action successful!");

  refetchPresale(svm, presale);

  expect(presale.presaleAccount.isUnsoldTokenActionPerformed == 1).to.be.true;
}

export async function withdraw(
  presale: Presale,
  userKeypair: Keypair,
  amount: BN,
  svm: LiteSVM
) {
  refetchPresale(svm, presale);
  let escrowState = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowState) {
    throw new Error("Escrow account not found");
  }
  const beforeDepositAmount = escrowState.getDepositRawAmount();

  const withdrawIxs = await createWithdrawIx({
    presaleProgram: presale.program,
    presaleAddress: presale.presaleAddress,
    presaleAccount: presale.presaleAccount,
    owner: userKeypair.publicKey,
    amount,
    transferHookAccountInfo: emptyTransferHookInfo(),
    registryIndex: new BN(0),
  });

  sendInstructions(svm, withdrawIxs, userKeypair.publicKey, [userKeypair]);
  console.log("Withdraw successful!");

  refetchPresale(svm, presale);
  escrowState = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowState) {
    throw new Error("Escrow account not found");
  }

  const afterDepositAmount = escrowState.getDepositRawAmount();
  const withdrawnAmount = beforeDepositAmount.sub(afterDepositAmount);

  expect(withdrawnAmount.eq(amount)).to.be.true;
}

export async function deposit(
  presale: Presale,
  userKeypair: Keypair,
  amount: BN,
  svm: LiteSVM
) {
  refetchPresale(svm, presale);
  let escrowWrapper = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowWrapper) {
    throw new Error("Escrow account not found");
  }

  const suggestedDepositAmount = escrowWrapper.suggestDepositAmount(
    presale.getParsedPresale(),
    amount
  );

  const depositFeeIncludedSuggestedAmount = calculateDepositFeeIncludedAmount(
    suggestedDepositAmount,
    new BN(presale.presaleAccount.presaleRegistries[0].depositFeeBps),
    Rounding.Up
  );

  console.log("Deposit amount:", amount.toString());
  console.log("Suggested deposit amount:", suggestedDepositAmount.toString());
  console.log(
    "Deposit fee included amount:",
    depositFeeIncludedSuggestedAmount.toString()
  );

  const beforeEscrowDepositAmount = escrowWrapper.getDepositRawAmount();
  const beforeEscrowDepositFeeAmount = escrowWrapper.getDepositFeeRawAmount();

  const depositIxs = await createDepositIx({
    presaleProgram: presale.program,
    presaleAddress: presale.presaleAddress,
    presaleAccount: presale.presaleAccount,
    owner: userKeypair.publicKey,
    amount,
    transferHookAccountInfo: emptyTransferHookInfo(),
    registryIndex: new BN(0),
  });

  const txSig = sendInstructions(svm, depositIxs, userKeypair.publicKey, [
    userKeypair,
  ]);
  console.log("Deposit Tx Sig:", txSig);
  console.log("Deposit successful!");

  refetchPresale(svm, presale);
  escrowWrapper = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowWrapper) {
    throw new Error("Escrow account not found");
  }

  const depositAmountRecorded = escrowWrapper
    .getDepositRawAmount()
    .sub(beforeEscrowDepositAmount);

  const depositFeeRecorded = escrowWrapper
    .getDepositFeeRawAmount()
    .sub(beforeEscrowDepositFeeAmount);

  expect(depositAmountRecorded.eq(suggestedDepositAmount)).to.be.true;

  expect(
    depositFeeRecorded.eq(
      depositFeeIncludedSuggestedAmount.sub(suggestedDepositAmount)
    )
  ).to.be.true;
}

export async function createEscrowWithProof(
  svm: LiteSVM,
  presale: Presale,
  presaleAddress: PublicKey,
  userKeypair: Keypair,
  whitelistWallets: WhitelistedWallet[]
) {
  const merkleProofResponses = await presale.createMerkleProofResponse({
    whitelistWallets,
  });

  const { merkle_root_config, deposit_cap, proof } =
    merkleProofResponses[
      `${userKeypair.publicKey.toBase58()}-${new BN(0).toString()}`
    ];

  const depositCap = new BN(deposit_cap);
  const merklerRootConfigPubkey = new PublicKey(merkle_root_config);

  const createEscrowIx = await createPermissionedEscrowWithMerkleProofIx({
    presaleProgram: presale.program,
    presaleAddress,
    owner: userKeypair.publicKey,
    payer: userKeypair.publicKey,
    merkleRootConfig: merklerRootConfigPubkey,
    registryIndex: new BN(0),
    depositCap,
    proof,
  });

  const txSig = sendInstructions(svm, [createEscrowIx], userKeypair.publicKey, [
    userKeypair,
  ]);
  console.log("Create Escrow Tx Sig:", txSig);

  const escrowAddress = deriveEscrow(
    presaleAddress,
    userKeypair.publicKey,
    new BN(0),
    presale.program.programId
  );

  refetchPresale(svm, presale);
  const escrowWrapper = fetchEscrowWrapper(svm, presale, userKeypair.publicKey);
  if (!escrowWrapper) {
    throw new Error("Escrow account not found");
  }

  expect(escrowWrapper.getIndividualDepositCap().eq(depositCap)).to.be.true;

  return escrowAddress;
}

export async function waitUntilTimestamp(
  svm: LiteSVM,
  timestamp: number
) {
  const currentTimestamp = getSvmTimestamp(svm);
  console.log(`Wait until ${timestamp}, now: ${currentTimestamp}`);
  if (timestamp > currentTimestamp) {
    warpToTimestamp(svm, timestamp);
  }
}

function encodeTokenAccountData(
  mint: PublicKey,
  owner: PublicKey,
  amount: bigint,
  isNative?: bigint
): Buffer {
  const data = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode(
    {
      mint,
      owner,
      amount,
      delegateOption: 0,
      delegate: PublicKey.default,
      state: 1,
      isNativeOption: isNative ? 1 : 0,
      isNative: isNative ?? BigInt(0),
      delegatedAmount: BigInt(0),
      closeAuthorityOption: 0,
      closeAuthority: PublicKey.default,
    },
    data
  );
  return data;
}

export async function initializeMerkleRootConfigs(
  svm: LiteSVM,
  presale: Presale,
  whitelistWallets: WhitelistedWallet[],
  userKeypair: Keypair
) {
  const walletPerTree = 10_000;
  const wallets = [...whitelistWallets];
  let version = 0;

  while (wallets.length > 0) {
    const chunkedWallets = wallets.splice(0, walletPerTree);
    const balanceTree = new BalanceTree(chunkedWallets);
    const merkleRootConfigIx = await createMerkleRootConfigIx({
      presaleProgram: presale.program,
      presaleAddress: presale.presaleAddress,
      root: balanceTree.getRoot(),
      version: new BN(version),
      creator: userKeypair.publicKey,
    });
    const txSig = sendInstructions(
      svm,
      [merkleRootConfigIx],
      userKeypair.publicKey,
      [userKeypair]
    );
    console.log("Init Merkle Root Config Tx Sig:", txSig);
    version++;
  }

  const versions = Array.from({ length: version }, (_, index) =>
    new BN(index)
  );
  const merkleRootConfigAddresses = versions.map((version) =>
    deriveMerkleRootConfig(
      presale.presaleAddress,
      presale.program.programId,
      version
    )
  );
  const accounts = merkleRootConfigAddresses.map((address) =>
    fetchAccountInfo(svm, address)
  );

  expect(accounts.every((acc) => acc !== null)).to.be.true;
}

export async function initPermissionedMerkleTreeFixedPricePresale(
  svm: LiteSVM,
  presaleMinimumCap: BN,
  presaleMaximumCap: BN,
  presaleStartTime: BN,
  presaleEndTime: BN,
  lockedVestingArgs: ILockedVestingArgs,
  userKeypair: Keypair,
  baseMint: PublicKey,
  quoteMint: PublicKey,
  uiPrice: Decimal,
  priceRounding: Rounding,
  presaleSupply: BN,
  depositFeeBps: BN
) {
  const baseMintAccount = fetchAccountInfo(svm, baseMint);
  const quoteMintAccount = fetchAccountInfo(svm, quoteMint);
  if (!baseMintAccount || !quoteMintAccount) {
    throw new Error("Mint account not found");
  }

  const baseMintState = unpackMint(baseMint, {
    ...baseMintAccount,
    data: Buffer.from(baseMintAccount.data),
  });

  const quoteMintState = unpackMint(quoteMint, {
    ...quoteMintAccount,
    data: Buffer.from(quoteMintAccount.data),
  });

  const buyerMinimumDepositCap = calculateMinimumQuoteAmountForBaseLamport(
    uiPrice,
    new BN(baseMintState.decimals),
    new BN(quoteMintState.decimals),
    priceRounding
  );
  const qPrice = uiPriceToQPrice(
    uiPrice.toNumber(),
    baseMintState.decimals,
    quoteMintState.decimals,
    priceRounding
  );

  const presaleAddress = derivePresale(
    baseMint,
    quoteMint,
    userKeypair.publicKey,
    presaleProgramId
  );
  const presaleVault = derivePresaleVault(presaleAddress, presaleProgramId);
  const quoteTokenVault = deriveQuoteTokenVault(
    presaleAddress,
    presaleProgramId
  );
  const presaleAuthority = derivePresaleAuthority(presaleProgramId);

  const currentTimestamp = new BN(getSvmTimestamp(svm).toString());
  const zero = new BN(0);
  const emptyRegistry = {
    presaleSupply: zero,
    totalDeposit: zero,
    totalEscrow: zero,
    totalClaimedToken: zero,
    totalRefundedQuoteToken: zero,
    buyerMinimumDepositCap: zero,
    buyerMaximumDepositCap: zero,
    totalDepositFee: zero,
    depositFeeBps: 0,
    padding0: new Array(14).fill(0),
    padding1: new Array(5).fill(zero),
  };
  const registry = {
    ...emptyRegistry,
    presaleSupply,
    buyerMinimumDepositCap,
    buyerMaximumDepositCap: presaleMaximumCap,
    depositFeeBps: depositFeeBps.toNumber(),
  };
  const maxPresaleRegistryCount = 5;
  const presaleRegistries = Array.from(
    { length: maxPresaleRegistryCount },
    (_, index) => (index === 0 ? registry : { ...emptyRegistry })
  );

  // FixedPricePresaleHandler stores qPrice first, followed by zeroed flags/padding
  // because disableWithdraw and disableEarlierPresaleEndOnceCapReached are false.
  const presaleModeRawData = [qPrice, zero, zero];

  const lockDuration = lockedVestingArgs.lockDuration;
  const vestDuration = lockedVestingArgs.vestDuration;
  const vestingStartTime = presaleEndTime.add(lockDuration);
  const vestingEndTime = vestingStartTime.add(vestDuration);

  const baseTokenProgram = baseMintAccount.owner;
  const quoteTokenProgram = quoteMintAccount.owner;

  const presaleAccount = {
    owner: userKeypair.publicKey,
    quoteMint,
    baseMint,
    baseTokenVault: presaleVault,
    quoteTokenVault,
    base: userKeypair.publicKey,
    padding0: 0,
    presaleMode: 0,
    whitelistMode: WhitelistMode.PermissionWithMerkleProof,
    padding1: new Array(5).fill(0),
    presaleMaximumCap,
    presaleMinimumCap,
    presaleStartTime: BN.max(presaleStartTime, currentTimestamp),
    presaleEndTime,
    presaleSupply,
    totalDeposit: zero,
    totalEscrow: zero,
    createdAt: currentTimestamp,
    lockDuration,
    vestDuration,
    immediateReleaseTimestamp: lockedVestingArgs.immediateReleaseTimestamp,
    padding2: zero,
    vestingStartTime,
    vestingEndTime,
    totalClaimedToken: zero,
    totalRefundedQuoteToken: zero,
    totalDepositFee: zero,
    depositFeeCollected: 0,
    padding3: new Array(7).fill(0),
    hasCreatorWithdrawn: 0,
    baseTokenProgramFlag: baseTokenProgram.equals(TOKEN_2022_PROGRAM_ID) ? 1 : 0,
    quoteTokenProgramFlag: quoteTokenProgram.equals(TOKEN_2022_PROGRAM_ID)
      ? 1
      : 0,
    totalPresaleRegistryCount: 1,
    unsoldTokenAction: UnsoldTokenAction.Refund,
    isUnsoldTokenActionPerformed: 0,
    immediateReleaseBps: lockedVestingArgs.immediateReleaseBps.toNumber(),
    presaleModeRawData,
    padding4: [zero, zero, zero, zero],
    presaleRegistries,
  };

  const program = createPresaleProgram(svm);
  const accountLayout = (program.coder.accounts as any).accountLayouts.get(
    "presale"
  );
  const presaleData = Buffer.alloc(8 + accountLayout.layout.span);
  Buffer.from(accountLayout.discriminator).copy(presaleData, 0);
  accountLayout.layout.encode(presaleAccount, presaleData, 8);
  setAccount(svm, presaleAddress, presaleData, presaleProgramId);

  const rentReserve = svm.minimumBalanceForRentExemption(
    BigInt(AccountLayout.span)
  );
  const baseIsNative = baseMint.equals(NATIVE_MINT);
  const baseVaultData = encodeTokenAccountData(
    baseMint,
    presaleAuthority,
    BigInt(presaleSupply.toString()),
    baseIsNative ? rentReserve : undefined
  );
  setAccount(svm, presaleVault, baseVaultData, baseTokenProgram);

  const quoteIsNative = quoteMint.equals(NATIVE_MINT);
  const quoteVaultData = encodeTokenAccountData(
    quoteMint,
    presaleAuthority,
    BigInt(0),
    quoteIsNative ? rentReserve : undefined
  );
  setAccount(svm, quoteTokenVault, quoteVaultData, quoteTokenProgram);

  return presaleAddress;
}

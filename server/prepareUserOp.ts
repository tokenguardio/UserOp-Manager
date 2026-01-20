import * as abstractionkit from "abstractionkit";
import { ethers } from "ethers";
import { encodePaymasterData } from './paymaster.ts';
import type { UserOperationWithPaymaster, PaymasterConfig, TimeConfig, TransactionConfig } from './types.ts';

const { SafeAccountV0_3_0: SafeAccount, Bundler } = abstractionkit;

export async function prepareUserOperation(
  transactions: TransactionConfig[],
  ownerPublicAddress: string,
  jsonRpcNodeProvider: string,
  bundlerUrl: string,
  entryPointAddress: string,
  chainId: bigint,
  paymasterSigner: ethers.Wallet,
  paymasterConfig: PaymasterConfig,
  timeConfig: TimeConfig
): Promise<{ userOperation: UserOperationWithPaymaster; smartAccount: any }> {
  console.log("\n=== PREPARING USER OPERATION ===");
  console.log("");

  // Initialize smart account
  const smartAccount = SafeAccount.initializeNewAccount([ownerPublicAddress]);

  // Create base UserOperation
  const metaTransactions: abstractionkit.MetaTransaction[] = transactions.map(tx => ({
    to: tx.to,
    value: tx.value,
    data: tx.data
  }));

  let userOperation = await smartAccount.createUserOperation(
    metaTransactions,
    jsonRpcNodeProvider,
    bundlerUrl
  );

  // Attach paymaster fields with initial signature
  userOperation.paymaster = paymasterConfig.address;
  userOperation.paymasterVerificationGasLimit = paymasterConfig.verificationGasLimit;
  userOperation.paymasterPostOpGasLimit = paymasterConfig.postOpGasLimit;

  userOperation.paymasterData = await encodePaymasterData(
    entryPointAddress,
    chainId,
    userOperation,
    paymasterSigner,
    paymasterConfig,
    timeConfig
  );

  // Re-estimate gas with bundler
  const bundler = new Bundler(bundlerUrl);

  try {
    const estimation = await bundler.estimateUserOperationGas(userOperation, entryPointAddress);

    // Apply estimates with buffer
    if (estimation.callGasLimit) userOperation.callGasLimit = BigInt(estimation.callGasLimit);
    if (estimation.verificationGasLimit) userOperation.verificationGasLimit = BigInt(estimation.verificationGasLimit);
    if (estimation.preVerificationGas) {
      const pvgWithBuffer = BigInt(estimation.preVerificationGas) * 110n / 100n;
      userOperation.preVerificationGas = pvgWithBuffer;
    }

    console.log("\nGas estimates:");
    console.log("  callGasLimit:", userOperation.callGasLimit.toString());
    console.log("  verificationGasLimit:", userOperation.verificationGasLimit.toString());
    console.log("  preVerificationGas:", userOperation.preVerificationGas.toString(), "(with 10% buffer)");
    console.log("");
  } catch (error: any) {
    console.error("  Gas estimation failed:", error.message);
    if (error.cause) {
      console.error("  Cause:", error.cause.message || error.cause);
    }
    throw error;
  }

  // Re-sign with updated gas values
  userOperation.paymasterData = await encodePaymasterData(
    entryPointAddress,
    chainId,
    userOperation,
    paymasterSigner,
    paymasterConfig,
    timeConfig
  );

  return { userOperation, smartAccount };
}
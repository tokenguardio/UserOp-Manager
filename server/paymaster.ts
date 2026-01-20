import { ethers, type TypedDataDomain, type TypedDataField } from "ethers";
import type { UserOperationWithPaymaster, PaymasterConfig, TimeConfig } from './types.ts';

export async function encodePaymasterData(
  entryPointAddress: string,
  chainId: bigint,
  userOperation: UserOperationWithPaymaster,
  paymasterSigner: ethers.Wallet,
  paymasterConfig: PaymasterConfig,
  timeConfig: TimeConfig
): Promise<string> {
  // Pack gas limits for v0.7 format
  const accountGasLimits = ethers.solidityPacked(
    ["uint128", "uint128"],
    [userOperation.verificationGasLimit, userOperation.callGasLimit]
  );

  const gasFees = ethers.solidityPacked(
    ["uint128", "uint128"],
    [userOperation.maxPriorityFeePerGas, userOperation.maxFeePerGas]
  );

  console.log("Packed fields:");
  console.log("  accountGasLimits:", accountGasLimits);
  console.log("  gasFees:", gasFees);

  // EIP-712 domain
  const domain: TypedDataDomain = {
    name: "MyPaymasterECDSASigner",
    version: "1",
    chainId,
    verifyingContract: paymasterConfig.address,
  };

  const types: Record<string, TypedDataField[]> = {
    UserOperationRequest: [
      { name: "sender", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "initCode", type: "bytes" },
      { name: "callData", type: "bytes" },
      { name: "accountGasLimits", type: "bytes32" },
      { name: "preVerificationGas", type: "uint256" },
      { name: "gasFees", type: "bytes32" },
      { name: "paymasterVerificationGasLimit", type: "uint256" },
      { name: "paymasterPostOpGasLimit", type: "uint256" },
      { name: "validAfter", type: "uint48" },
      { name: "validUntil", type: "uint48" },
    ],
  };

  const value = {
    sender: userOperation.sender,
    nonce: userOperation.nonce,
    initCode: userOperation.initCode ?? "0x",
    callData: userOperation.callData,
    accountGasLimits: accountGasLimits,
    preVerificationGas: userOperation.preVerificationGas,
    gasFees: gasFees,
    paymasterVerificationGasLimit: paymasterConfig.verificationGasLimit,
    paymasterPostOpGasLimit: paymasterConfig.postOpGasLimit,
    validAfter: timeConfig.validAfter,
    validUntil: timeConfig.validUntil,
  };

  console.log("\nEIP-712 Domain:");
  console.log("  name:", domain.name);
  console.log("  version:", domain.version);
  console.log("  chainId:", domain.chainId?.toString());
  console.log("  verifyingContract:", domain.verifyingContract);
  console.log("\nEIP-712 Value (key fields):");
  console.log("  sender:", value.sender);
  console.log("  nonce:", value.nonce.toString());
  console.log("  preVerificationGas:", value.preVerificationGas.toString());
  console.log("  validAfter:", value.validAfter.toString());
  console.log("  validUntil:", value.validUntil.toString());

  const signature = await paymasterSigner.signTypedData(domain, types, value);
  console.log("  Signature:", signature);

  // Pack as raw bytes: uint48 validAfter + uint48 validUntil + signature (65 bytes)
  const validAfterHex = timeConfig.validAfter.toString(16).padStart(12, '0');
  const validUntilHex = timeConfig.validUntil.toString(16).padStart(12, '0');
  const sigHex = signature.slice(2);

  const finalPaymasterData = "0x" + validAfterHex + validUntilHex + sigHex;

  return finalPaymasterData;
}

export function calculateTimeWindow(durationMinutes: number = 10): TimeConfig {
  const validAfter = 0n;
  const validUntil = BigInt(Math.floor(Date.now() / 1000) + 60 * durationMinutes);

  return { validAfter, validUntil };
}
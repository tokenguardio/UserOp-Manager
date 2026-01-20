import type { ethers } from "ethers";

export interface PaymasterConfig {
  address: string;
  verificationGasLimit: bigint;
  postOpGasLimit: bigint;
  validAfter: bigint;
}

export interface UserOperationWithPaymaster {
  sender: string;
  nonce: bigint;
  initCode?: string | null;
  callData: string;
  callGasLimit: bigint;
  verificationGasLimit: bigint;
  preVerificationGas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  paymaster?: string | null;
  paymasterVerificationGasLimit?: bigint | null;
  paymasterPostOpGasLimit?: bigint | null;
  paymasterData?: string | null;
  signature?: string | null;
}

export interface TimeConfig {
  validAfter: bigint;
  validUntil: bigint;
}

export interface TransactionConfig {
  to: string;
  value: bigint;
  data: string;
}
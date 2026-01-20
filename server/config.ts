import * as dotenv from 'dotenv';
import type { PaymasterConfig } from './types.ts';

dotenv.config();

export const config = {
  chainId: BigInt(process.env.CHAIN_ID as string),
  bundlerUrl: process.env.BUNDLER_URL as string,
  jsonRpcNodeProvider: process.env.JSON_RPC_NODE_PROVIDER as string,
  ownerPublicAddress: process.env.PUBLIC_ADDRESS as string,
  ownerPrivateKey: process.env.PRIVATE_KEY as string,
  entryPointAddress: process.env.ENTRYPOINT_ADDRESS as string,
  paymasterSignerPk: process.env.PAYMASTER_SIGNER_PK as string,
};

export const paymasterConfig: PaymasterConfig = {
  address: process.env.PAYMASTER_ADDRESS as string,
  verificationGasLimit: 150_000n,
  postOpGasLimit: 60_000n,
  validAfter: 0n,
};

export function logConfig(): void {
  console.log("Configuration:");
  console.log("  Chain ID:", config.chainId.toString());
  console.log("  Bundler URL:", config.bundlerUrl);
  console.log("  EntryPoint:", config.entryPointAddress);
  console.log("  Paymaster:", paymasterConfig.address);
  console.log("  Owner Address:", config.ownerPublicAddress);
  console.log("");
}
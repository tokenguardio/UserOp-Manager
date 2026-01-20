import * as fs from "fs";
import * as path from "path";
import type { UserOperationWithPaymaster } from "./types.ts";
import { config } from "./config.ts";

// Define and create artifact directory
const ARTIFACT_DIR = path.resolve(process.cwd(), '.tmp');
if (!fs.existsSync(ARTIFACT_DIR)) {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
}

const BUNDLER_PAYLOAD_PATH = path.resolve(ARTIFACT_DIR, 'userop-bundler-payload.json');
const BUNDLER_RESPONSE_PATH = path.resolve(ARTIFACT_DIR, 'userop-bundler-response.json');

type Hex = `0x${string}`;
const isHex = (v: unknown): v is Hex => typeof v === "string" && v.startsWith("0x");
const toHex = (n: bigint): Hex => ("0x" + n.toString(16)) as Hex;
const toBig = (v: any): bigint => { try { return BigInt(v as any); } catch { return 0n; } };
const safeHex = (v: string | undefined): Hex => (v ?? "0x") as Hex;

function buildRpcUserOpV07(uo: any) {
  // We DO NOT add initCode at all for v0.7 (SDK handles factory path).
  const rpc: Record<string, any> = {
    sender: uo.sender,
    nonce: toHex(toBig(uo.nonce)),
    callData: safeHex(uo.callData),
    callGasLimit: toHex(toBig(uo.callGasLimit)),
    verificationGasLimit: toHex(toBig(uo.verificationGasLimit)),
    preVerificationGas: toHex(toBig(uo.preVerificationGas)),
    maxFeePerGas: toHex(toBig(uo.maxFeePerGas)),
    maxPriorityFeePerGas: toHex(toBig(uo.maxPriorityFeePerGas)),
    signature: safeHex(uo.signature),
  };
  if (uo.paymaster) {
    rpc.paymaster = uo.paymaster;
    if (uo.paymasterVerificationGasLimit !== undefined)
      rpc.paymasterVerificationGasLimit = toHex(toBig(uo.paymasterVerificationGasLimit));
    if (uo.paymasterPostOpGasLimit !== undefined)
      rpc.paymasterPostOpGasLimit = toHex(toBig(uo.paymasterPostOpGasLimit));
    if (uo.paymasterData) rpc.paymasterData = safeHex(uo.paymasterData);
  }
  return rpc;
}

// Changed return type from Promise<void>
export async function sendUserOperation(
  userOperation: UserOperationWithPaymaster,
  smartAccount: any,
  bundlerUrl: string,
  targetAddress?: string
): Promise<{ userOperationHash: string; receipt: any }> {
  console.log("\n=== SENDING USER OPERATION ===\n");
  console.log("Sending UserOperation to bundler...");
  console.log("Sending at timestamp:", Math.floor(Date.now() / 1000));

  // Build a read-only RPC view for logging/persisting (SDK will send its own payload)
  const rpcUserOp = buildRpcUserOpV07(userOperation);

  // Persist the exact RPC payload we expect on the wire (for diffing with working one)
  try {
    const payload = {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "eth_sendUserOperation",
      params: [rpcUserOp, config.entryPointAddress],
    };
    fs.writeFileSync(BUNDLER_PAYLOAD_PATH, JSON.stringify(payload, null, 2));
    console.log(`Saved ${path.basename(BUNDLER_PAYLOAD_PATH)}`);
  } catch {}

  try {
    // We pass the original userOperation to SDK; no field surgery here.
    const sendUserOperationResponse = await smartAccount.sendUserOperation(userOperation, bundlerUrl);

    try {
      fs.writeFileSync(
        BUNDLER_RESPONSE_PATH,
        JSON.stringify({ userOperationHash: sendUserOperationResponse.userOperationHash }, null, 2)
      );
      console.log(`Saved ${path.basename(BUNDLER_RESPONSE_PATH)}`);
    } catch {}

    console.log("UserOperation sent successfully!");
    console.log("UserOpHash:", sendUserOperationResponse.userOperationHash);
    console.log("");
    console.log("Waiting for inclusion...");

    const userOperationReceiptResult = await sendUserOperationResponse.included();

    console.log("\nUserOperation receipt received!");
    console.log("   Success:", userOperationReceiptResult.success);
    console.log("   Tx hash:", userOperationReceiptResult.receipt?.transactionHash);
    console.log("   Block:", userOperationReceiptResult.receipt?.blockNumber);
    console.log("   Gas used:", userOperationReceiptResult.receipt?.gasUsed?.toString());

    if (userOperationReceiptResult.success) {
      console.log(`\nSuccess! Transaction executed`);
      if (targetAddress) console.log(`   Target address: ${targetAddress}`);
      console.log(`   Transaction hash: ${userOperationReceiptResult.receipt.transactionHash}`);
    } else {
      console.log("\nUserOperation execution failed");
    }
    
    // Return the hash and the full receipt object
    return {
      userOperationHash: sendUserOperationResponse.userOperationHash,
      receipt: userOperationReceiptResult
    };

  } catch (error: any) {
    console.error("\nError sending UserOperation:");
    console.error("Message:", error.message);
    if (error.cause) console.error("Cause:", error.cause.message || error.cause);
    console.error("Full error:", error);
    try {
      fs.writeFileSync(
        BUNDLER_RESPONSE_PATH,
        JSON.stringify(
          { errorMessage: error.message, cause: error.cause?.message ?? String(error.cause ?? "") },
          null,
          2
        )
      );
      console.log(`Saved ${path.basename(BUNDLER_RESPONSE_PATH)} (error)`);
    } catch {}
    throw error;
  }
}
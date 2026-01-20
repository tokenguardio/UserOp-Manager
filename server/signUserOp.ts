/**
 * Signs a normalized user operation using the abstractionkit SDK.
 */

export async function signUserOperation(
  normalizedUserOp: any,
  smartAccountInstance: any,
  ownerPrivateKey: string,
  chainId: bigint
): Promise<string> {
  console.log("=== SIGNING USER OPERATION ===");
  console.log("");

  const signature = smartAccountInstance.signUserOperation(
    normalizedUserOp,
    [ownerPrivateKey],
    chainId
  );

  console.log("Signature:");
  console.log("  ", signature.slice(0, 66) + "..." + signature.slice(-10));
  console.log("");
  
  return signature;
}

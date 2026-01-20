import express, { Request, Response } from 'express';
import cors from 'cors';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { ethers } from 'ethers';
import * as abstractionkit from 'abstractionkit';
import { prepareUserOperation } from './prepareUserOp';
import { sendUserOperation } from './sendUserOp';
import { signUserOperation } from './signUserOp';
import { calculateTimeWindow } from './paymaster';
import { config as cfgFromCode, paymasterConfig } from './config';
import type { TransactionConfig } from './types';

const { SafeAccountV0_3_0: SafeAccount } = abstractionkit;

dotenv.config();

const app = express();
const PORT = 4338;

app.use(cors());
app.use(express.json());

// Allow BigInt in JSON
app.set('json replacer', (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

// ---------- util ----------
const ARTIFACT_DIR = path.resolve(process.cwd(), '.tmp');
if (!fs.existsSync(ARTIFACT_DIR)) {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
}

const PREPARED_PATH = path.resolve(ARTIFACT_DIR, 'userop-prepared.json');   // minimal op saved after prepare
const SPONSORED_PATH = path.resolve(ARTIFACT_DIR, 'userop-sponsored.json'); // op + paymasterData after sponsor
const SIGNED_PATH = path.resolve(ARTIFACT_DIR, 'userop-signed.json');
const SENT_PATH = path.resolve(ARTIFACT_DIR, 'userop-sent.json');
const HELPER_RESPONSE_PATH = path.resolve(ARTIFACT_DIR, 'userop-bundler-response.json');
const BUNDLER_PAYLOAD_PATH = path.resolve(ARTIFACT_DIR, 'userop-bundler-payload.json');

const fileExists = (p: string) => fs.existsSync(p);
const readText = (p: string) => (fileExists(p) ? fs.readFileSync(p, 'utf8') : null);
const writeText = (p: string, t: string) => fs.writeFileSync(p, t, 'utf8');

const toDec = (v: bigint) => v.toString(10);
const toBig = (name: string, v: any): bigint => {
  try {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number') return BigInt(Math.trunc(v));
    if (typeof v === 'string') {
      if (v.startsWith('0x')) return BigInt(v);
      return BigInt(v);
    }
    return BigInt(v);
  } catch {
    throw new Error(`${name} must be bigint-coercible (got ${v})`);
  }
};
const mustHex = (name: string, v: any): string => {
  if (typeof v !== 'string' || !v.startsWith('0x')) throw new Error(`${name} must be 0x-hex`);
  return v;
};

// Helper function to get block explorer URL
function getExplorerUrl(chainId: bigint, txHash?: string, address?: string): string {
  const chainIdNum = Number(chainId);
  
  // Map chain IDs to explorer base URLs
  const explorers: Record<number, string> = {
    1: 'https://etherscan.io',
    5: 'https://goerli.etherscan.io',
    11155111: 'https://sepolia.etherscan.io',
    137: 'https://polygonscan.com',
    80001: 'https://mumbai.polygonscan.com',
    42161: 'https://arbiscan.io',
    421613: 'https://goerli.arbiscan.io',
    10: 'https://optimistic.etherscan.io',
    420: 'https://goerli-optimism.etherscan.io',
    8453: 'https://basescan.org',
    84531: 'https://goerli.basescan.org',
  };

  const baseUrl = explorers[chainIdNum] || 'https://etherscan.io';
  
  if (txHash) {
    return `${baseUrl}/tx/${txHash}`;
  }
  if (address) {
    return `${baseUrl}/address/${address}`;
  }
  return baseUrl;
}

// In-memory state (lightweight)
let preparedUserOp: any = null;   // minimal fields (no paymasterData) after /prepare
let sponsoredUserOp: any = null;  // includes paymasterData after /sponsor
let signedUserOp: any = null;
let smartAccountInstance: any = null;
let lastRecipient: string | null = null;
let lastAmountEth: string | null = null;

// Merge .env + code config
const config = {
  chainId: cfgFromCode.chainId,
  bundlerUrl: cfgFromCode.bundlerUrl,
  jsonRpcNodeProvider: cfgFromCode.jsonRpcNodeProvider,
  entryPointAddress: cfgFromCode.entryPointAddress,
  ownerPublicAddress: cfgFromCode.ownerPublicAddress,
  ownerPrivateKey: cfgFromCode.ownerPrivateKey,
  paymasterSignerPk: cfgFromCode.paymasterSignerPk,
  paymasterServiceUrl: process.env.PAYMASTER_SERVICE_URL || '',
  paymasterAddress: process.env.PAYMASTER_ADDRESS 
};

// --- env file helpers for UI form ---
function readEnvFile(): Record<string, string> {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [k, ...rest] = t.split('=');
    out[k.trim()] = rest.join('=').trim();
  }
  return out;
}
function writeEnvFile(vars: Record<string, string>) {
  const envPath = path.resolve(process.cwd(), '.env');
  const body = Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n');
  fs.writeFileSync(envPath, body, 'utf8');
}

// ---------- userop normalization ----------
// We keep internal representation with bigints for gas fields.
// Minimal object we expose to sponsor service is decimal strings.
type MinimalUO = {
  sender: string;
  nonce: string; // decimal
  callData: string; // hex
  callGasLimit: string; // decimal
  verificationGasLimit: string; // decimal
  preVerificationGas: string; // decimal
  maxFeePerGas: string; // decimal
  maxPriorityFeePerGas: string; // decimal
  paymaster?: string;
  paymasterVerificationGasLimit?: string;
  paymasterPostOpGasLimit?: string;
  // no signature, no paymasterData here
};

function toMinimalDecimal(uo: any): MinimalUO {
  return {
    sender: uo.sender,
    nonce: toDec(toBig('nonce', uo.nonce)),
    callData: mustHex('callData', uo.callData),
    callGasLimit: toDec(toBig('callGasLimit', uo.callGasLimit)),
    verificationGasLimit: toDec(toBig('verificationGasLimit', uo.verificationGasLimit)),
    preVerificationGas: toDec(toBig('preVerificationGas', uo.preVerificationGas)),
    maxFeePerGas: toDec(toBig('maxFeePerGas', uo.maxFeePerGas)),
    maxPriorityFeePerGas: toDec(toBig('maxPriorityFeePerGas', uo.maxPriorityFeePerGas)),
    paymaster: uo.paymaster ?? undefined,
    paymasterVerificationGasLimit:
      uo.paymasterVerificationGasLimit != null ? toDec(toBig('paymasterVerificationGasLimit', uo.paymasterVerificationGasLimit)) : undefined,
    paymasterPostOpGasLimit:
      uo.paymasterPostOpGasLimit != null ? toDec(toBig('paymasterPostOpGasLimit', uo.paymasterPostOpGasLimit)) : undefined
  };
}

function fromMinimalToNormalized(uo: MinimalUO & { paymasterData?: string; signature?: string }) {
  const out: any = {
    sender: uo.sender,
    nonce: toBig('nonce', uo.nonce),
    callData: mustHex('callData', uo.callData),
    callGasLimit: toBig('callGasLimit', uo.callGasLimit),
    verificationGasLimit: toBig('verificationGasLimit', uo.verificationGasLimit),
    preVerificationGas: toBig('preVerificationGas', uo.preVerificationGas),
    maxFeePerGas: toBig('maxFeePerGas', uo.maxFeePerGas),
    maxPriorityFeePerGas: toBig('maxPriorityFeePerGas', uo.maxPriorityFeePerGas),
    paymaster: uo.paymaster ?? null,
    paymasterVerificationGasLimit: uo.paymasterVerificationGasLimit ? toBig('paymasterVerificationGasLimit', uo.paymasterVerificationGasLimit) : undefined,
    paymasterPostOpGasLimit: uo.paymasterPostOpGasLimit ? toBig('paymasterPostOpGasLimit', uo.paymasterPostOpGasLimit) : undefined,
    paymasterData: uo.paymasterData ?? null,
    signature: uo.signature ?? '0x'
  };
  return out;
}

// ---------- helper parsing for helper artifacts ----------
function parseHelperResponse() {
  try {
    const raw = readText(HELPER_RESPONSE_PATH);
    if (!raw) return null;
    const resp = JSON.parse(raw);
    let userOpHash: string | undefined;
    let txHash: string | undefined;
    let blockNumber: string | undefined;
    let gasUsed: string | undefined;

    if (typeof resp.userOperationHash === 'string') userOpHash = resp.userOperationHash;

    const r = resp.receipt ?? resp.included ?? resp.result ?? null;
    if (r && typeof r === 'object') {
      if (typeof r.transactionHash === 'string') txHash = r.transactionH;
      if (r.blockNumber != null) blockNumber = String(r.blockNumber);
      if (r.gasUsed != null) gasUsed = String(r.gasUsed);
    }
    if (!txHash && typeof resp.transactionHash === 'string') txHash = resp.transactionHash;

    if (!userOpHash && !txHash) return null;
    return { userOpHash, txHash, blockNumber, gasUsed, raw: resp };
  } catch {
    return null;
  }
}

// ---------- API ----------

app.get('/api/health', (_req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));

// Config for UI (now includes PAYMASTER_SERVICE_URL)
app.get('/api/config', (_req, res) => {
  try {
    const envVars = readEnvFile();
    res.json({
      success: true,
      config: {
        CHAIN_ID: envVars.CHAIN_ID || '',
        BUNDLER_URL: envVars.BUNDLER_URL || '',
        JSON_RPC_NODE_PROVIDER: envVars.JSON_RPC_NODE_PROVIDER || '',
        PUBLIC_ADDRESS: envVars.PUBLIC_ADDRESS || '',
        PRIVATE_KEY: envVars.PRIVATE_KEY || '',
        ENTRYPOINT_ADDRESS: envVars.ENTRYPOINT_ADDRESS || '',
        PAYMASTER_ADDRESS: envVars.PAYMASTER_ADDRESS || '', // Added
        PAYMASTER_SIGNER_PK: envVars.PAYMASTER_SIGNER_PK || '',
        PAYMASTER_SERVICE_URL: envVars.PAYMASTER_SERVICE_URL || ''
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/config', (req, res) => {
  try {
    const envVars = readEnvFile();
    Object.entries(req.body).forEach(([k, v]) => {
      if (v !== undefined) envVars[k] = String(v);
    });
    writeEnvFile(envVars);
    dotenv.config({ override: true });
    // refresh merged config
    config.paymasterServiceUrl = envVars.PAYMASTER_SERVICE_URL || config.paymasterServiceUrl;
    config.paymasterAddress = envVars.PAYMASTER_ADDRESS || config.paymasterAddress;
    res.json({ success: true, message: 'Configuration saved successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Fetch files content for details (optional)
app.get('/api/files/:name', (req, res) => {
  const allow = new Set([
    'userop-prepared.json',
    'userop-sponsored.json',
    'userop-signed.json',
    'userop-sent.json',
    'userop-bundler-response.json'
  ]);
  const name = req.params.name;
  if (!allow.has(name)) return res.status(404).json({ success: false, error: 'Not allowed' });
  const full = path.resolve(process.cwd(), name);
  if (!fileExists(full)) return res.status(404).json({ success: false, error: 'File not found' });
  res.type('application/json').send(readText(full));
});

// 1) PREPARE
app.post('/api/prepare', async (req: Request, res: Response) => {
  try {
    const { recipient, amount } = req.body;
    if (!recipient || !amount) {
      return res.status(400).json({ success: false, error: 'Recipient and amount are required' });
    }
    lastRecipient = recipient;
    lastAmountEth = amount;

    // Add runtime check to ensure paymasterAddress is set
    if (!config.paymasterAddress || config.paymasterAddress.length === 0) {
      throw new Error('Paymaster Address is not set. Please set it in the Settings panel.');
    }

    const wei = ethers.parseEther(amount);
    const txs: TransactionConfig[] = [{ to: recipient, value: wei, data: '0x' }];

    const provider = new ethers.JsonRpcProvider(config.jsonRpcNodeProvider);
    const paymasterSigner = new ethers.Wallet(config.paymasterSignerPk, provider);
    const timeConfig = calculateTimeWindow(10);

    // Use the dynamic, in-memory config address
    const dynamicPaymasterConfig = {
      ...paymasterConfig,
      address: config.paymasterAddress
    };

    const result = await prepareUserOperation(
      txs,
      config.ownerPublicAddress,
      config.jsonRpcNodeProvider,
      config.bundlerUrl,
      config.entryPointAddress,
      config.chainId,
      paymasterSigner,
      dynamicPaymasterConfig,
      timeConfig
    );

    const minimal = toMinimalDecimal(result.userOperation);
    preparedUserOp = minimal;
    sponsoredUserOp = null;
    signedUserOp = null;

    const preparedPayload = {
      chainId: String(config.chainId),
      userOperation: minimal,
      targetWalletAddress: recipient,
      amountEth: amount,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(PREPARED_PATH, JSON.stringify(preparedPayload, null, 2));

    console.log("Saved:", path.basename(PREPARED_PATH));
    console.log("");

    res.json({
      success: true,
      userOperation: minimal,
      logs: [
        { level: 'success', step: 'prepare', message: 'User operation prepared' },
        { 
          level: 'info', 
          step: 'prepare', 
          message: `Saved ${path.basename(PREPARED_PATH)}`,
          meta: { path: PREPARED_PATH, fileName: path.basename(PREPARED_PATH), content: readText(PREPARED_PATH) }
        }
      ]
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
      logs: [{ level: 'error', step: 'prepare', message: `Failed: ${error.message}` }]
    });
  }
});

// 2) SPONSOR
app.post('/api/sponsor', async (_req: Request, res: Response) => {
  try {
    if (!preparedUserOp) {
      const raw = readText(PREPARED_PATH);
      if (!raw) return res.status(400).json({ success: false, error: 'No prepared operation. Please prepare first.' });
      const parsed = JSON.parse(raw);
      if (!parsed?.userOperation) return res.status(400).json({ success: false, error: 'Prepared file missing userOperation.' });
      preparedUserOp = parsed.userOperation as MinimalUO;
      lastRecipient = parsed.targetWalletAddress || lastRecipient;
      lastAmountEth = parsed.amountEth || lastAmountEth;
    }

    if (!config.paymasterServiceUrl) {
      return res.status(400).json({ success: false, error: 'PAYMASTER_SERVICE_URL not set in .env' });
    }

    console.log("=== SPONSORING USER OPERATION ===");
    console.log("");

    const body = {
      chainId: String(config.chainId),
      userOperation: preparedUserOp
    };

    const url = `${config.paymasterServiceUrl.replace(/\/+$/, '')}/user-operation/sponsor`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Sponsor service ${resp.status}: ${text}`);
    }

    const json = await resp.json() as any;

    const paymasterData: string | undefined =
      json.paymasterData ||
      json.result?.paymasterData ||
      json.userOperation?.paymasterData;

    if (!paymasterData || typeof paymasterData !== 'string' || !paymasterData.startsWith('0x')) {
      throw new Error('Sponsor response missing valid paymasterData');
    }

    // Decode time window from paymasterData
    // Format: 0x + validAfter (6 bytes) + validUntil (6 bytes) + signature (65 bytes)
    const dataWithoutPrefix = paymasterData.slice(2);
    
    const validAfterHex = dataWithoutPrefix.slice(0, 12);
    const validUntilHex = dataWithoutPrefix.slice(12, 24);
    
    const validUntil = parseInt(validUntilHex, 16);
    const validAfter = parseInt(validAfterHex, 16);
    
    const validUntilDate = new Date(validUntil * 1000).toISOString();
    const validAfterDate = new Date(validAfter * 1000).toISOString();

    console.log("Paymaster signature validity:");
    console.log("  Valid from:", validAfterDate);
    console.log("  Valid until:", validUntilDate);
    console.log("");

    const selectedPolicy = json.selectedPolicy || json.result?.selectedPolicy;
    const acceptedRule = json.acceptedRule || json.result?.acceptedRule;

    const merged: MinimalUO & { paymasterData: string } = { ...preparedUserOp, paymasterData };

    const sponsoredPayload = {
      chainId: String(config.chainId),
      userOperation: merged,
      targetWalletAddress: lastRecipient || undefined,
      amountEth: lastAmountEth || undefined,
      selectedPolicy,
      acceptedRule,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(SPONSORED_PATH, JSON.stringify(sponsoredPayload, null, 2));

    console.log("Saved:", path.basename(SPONSORED_PATH));
    console.log("");

    sponsoredUserOp = merged;

    const logs: any[] = [
      { level: 'success', step: 'sponsor', message: 'PaymasterData attached' },
      { level: 'info', step: 'sponsor', message: `Valid from: ${validAfterDate} to ${validUntilDate}` }
    ];

    if (selectedPolicy?.name) {
      logs.push({
        level: 'info',
        step: 'sponsor',
        message: `Policy: ${selectedPolicy.name}${selectedPolicy.id ? ` (${selectedPolicy.id})` : ''}`
      });
    }

    if (acceptedRule) {
      const ruleDetails: string[] = [];
      if (acceptedRule.interval_id) ruleDetails.push(`${acceptedRule.interval_id}`);
      if (acceptedRule.metric_id) ruleDetails.push(acceptedRule.metric_id);
      if (acceptedRule.scope_id) ruleDetails.push(`PER ${acceptedRule.scope_id}`);
      if (acceptedRule.comparator_id) ruleDetails.push(acceptedRule.comparator_id);
      if (acceptedRule.value) ruleDetails.push(acceptedRule.value);

      const ruleMessage = ruleDetails.length > 0 
        ? `Rule: ${ruleDetails.join(' ')}`
        : `Rule ID: ${acceptedRule.id}`;

      logs.push({ level: 'info', step: 'sponsor', message: ruleMessage });
    }

    logs.push({ level: 'info', step: 'sponsor', message: `Saved ${path.basename(SPONSORED_PATH)}`,
      meta: { path: SPONSORED_PATH, fileName: path.basename(SPONSORED_PATH), content: readText(SPONSORED_PATH) }
    });

    res.json({
      success: true,
      userOperation: merged,
      selectedPolicy,
      acceptedRule,
      logs
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
      logs: [{ level: 'error', step: 'sponsor', message: `Failed: ${error.message}` }]
    });
  }
});

// 3) SIGN
app.post('/api/sign', async (_req: Request, res: Response) => {
  try {
    if (!sponsoredUserOp) {
      const raw = readText(SPONSORED_PATH);
      if (!raw) return res.status(400).json({ success: false, error: 'No sponsored operation. Please sponsor first.' });
      const parsed = JSON.parse(raw);
      if (!parsed?.userOperation) return res.status(400).json({ success: false, error: 'Sponsored file missing userOperation.' });
      sponsoredUserOp = parsed.userOperation;
      lastRecipient = parsed.targetWalletAddress || lastRecipient;
      lastAmountEth = parsed.amountEth || lastAmountEth;
    }

    if (!smartAccountInstance) {
      smartAccountInstance = SafeAccount.initializeNewAccount([cfgFromCode.ownerPublicAddress]);
    }
    const normalized = fromMinimalToNormalized(sponsoredUserOp);
    
    const signature = await signUserOperation(
      normalized,
      smartAccountInstance,
      cfgFromCode.ownerPrivateKey,
      cfgFromCode.chainId
    );

    const signed = { ...sponsoredUserOp, signature };
    signedUserOp = signed;

    const signedPayload = {
      chainId: String(config.chainId),
      userOperation: signed,
      targetWalletAddress: lastRecipient || undefined,
      amountEth: lastAmountEth || undefined,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(SIGNED_PATH, JSON.stringify(signedPayload, null, 2));

    console.log("Saved:", path.basename(SIGNED_PATH));
    console.log("");

    res.json({
      success: true,
      logs: [
        { level: 'success', step: 'sign', message: 'User operation signed' },
        { 
          level: 'info', 
          step: 'sign', 
          message: `Saved ${path.basename(SIGNED_PATH)}`,
          meta: { path: SIGNED_PATH, fileName: path.basename(SIGNED_PATH), content: readText(SIGNED_PATH) }
        }
      ]
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
      logs: [{ level: 'error', step: 'sign', message: `Failed: ${error.message}` }]
    });
  }
});

// 4) SEND
app.post('/api/send', async (_req: Request, res: Response) => {
  try {
    if (!signedUserOp) {
      const raw = readText(SIGNED_PATH);
      if (!raw) return res.status(400).json({ success: false, error: 'No signed operation. Please sign first.' });
      const parsed = JSON.parse(raw);
      if (!parsed?.userOperation) return res.status(400).json({ success: false, error: 'Signed file missing userOperation.' });
      signedUserOp = parsed.userOperation;
      lastRecipient = parsed.targetWalletAddress || lastRecipient;
      lastAmountEth = parsed.amountEth || lastAmountEth;
    }

    if (!smartAccountInstance) {
      smartAccountInstance = SafeAccount.initializeNewAccount([cfgFromCode.ownerPublicAddress]);
    }

    const normalized = fromMinimalToNormalized(signedUserOp);

    const helper = sendUserOperation as unknown as (
      uo: any,
      smartAccount: any,
      bundlerUrl: string,
      targetWalletAddress?: string
    ) => Promise<{ userOperationHash: string; receipt: any }>;

    // helperResult now contains the hash and the receipt
    const helperResult = await helper(normalized, smartAccountInstance, cfgFromCode.bundlerUrl, lastRecipient ?? undefined);

    const userOpHash = helperResult.userOperationHash;
    // Handle nested receipt object
    const receipt = helperResult.receipt?.receipt || helperResult.receipt; 

    const txHash = receipt?.transactionHash;
    const blockNumber = receipt?.blockNumber?.toString();
    const gasUsed = receipt?.gasUsed?.toString();

    const sentSummary = {
      userOpHash, txHash, blockNumber, gasUsed,
      recipient: lastRecipient ?? undefined,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(SENT_PATH, JSON.stringify(sentSummary, null, 2));

    console.log("Saved:", path.basename(SENT_PATH));
    console.log("");

    // Generate explorer links
    const txLink = txHash ? getExplorerUrl(config.chainId, txHash) : undefined;
    const addressLink = lastRecipient ? getExplorerUrl(config.chainId, undefined, lastRecipient) : undefined;

    if (txHash && txLink) {
      console.log("Transaction hash:", txHash);
      console.log("  View on explorer:", txLink);
      console.log("");
    }

    if (lastRecipient && addressLink) {
      console.log("Recipient:", lastRecipient);
      console.log("  View on explorer:", addressLink);
      console.log("");
    }

    // Clear state
    preparedUserOp = null;
    sponsoredUserOp = null;
    signedUserOp = null;
    smartAccountInstance = null;
    lastRecipient = null;
    lastAmountEth = null;
    
    // Define the logs array for the frontend
    const logsForFrontend: any[] = [
      { level: 'success', step: 'send', message: 'User operation sent' },
      { level: 'info', step: 'send', message: `UserOpHash: ${userOpHash}` },
      { level: 'info', step: 'send', message: `Tx hash: ${txHash}` },
      { level: 'info', step: 'send', message: `Block: ${blockNumber}` },
      { level: 'info', step: 'send', message: `Gas used: ${gasUsed}` },
      { 
        level: 'info', 
        step: 'send', 
        message: `Saved ${path.basename(SENT_PATH)}`,
        meta: { path: SENT_PATH, fileName: path.basename(SENT_PATH), content: readText(SENT_PATH) }
      }
    ];
    
    // Add explorer links (which were already generated) to the logs
    if (txLink) {
      logsForFrontend.push({ level: 'info', step: 'send', message: `View transaction: ${txLink}` });
    }
    if (addressLink) {
      logsForFrontend.push({ level: 'info', step: 'send', message: `View recipient: ${addressLink}` });
    }

    res.json({
      success: true,
      userOpHash,
      txHash,
      blockNumber,
      gasUsed,
      explorerLinks: {
        transaction: txLink,
        recipient: addressLink
      },
      logs: logsForFrontend // Send our new logs array
    });

  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
      logs: [{ level: 'error', step: 'send', message: `Failed: ${error.message}` }]
    });
  }
});

// 5) EXECUTE-ALL
app.post('/api/execute-all', async (req: Request, res: Response) => {
  const logs: any[] = [];
  try {
    const { recipient, amount } = req.body;
    if (!recipient || !amount) {
      return res.status(400).json({ success: false, error: 'Recipient and amount are required' });
    }

    // Add runtime check to ensure paymasterAddress is set
    if (!config.paymasterAddress || config.paymasterAddress.length === 0) {
      throw new Error('Paymaster Address is not set. Please set it in the Settings panel.');
    }

    // PREPARE
    const wei = ethers.parseEther(amount);
    const txs: TransactionConfig[] = [{ to: recipient, value: wei, data: '0x' }];
    const provider = new ethers.JsonRpcProvider(config.jsonRpcNodeProvider);
    const paymasterSigner = new ethers.Wallet(config.paymasterSignerPk, provider);
    const timeConfig = calculateTimeWindow(10);

    // Use the dynamic, in-memory config address
    const dynamicPaymasterConfig = {
      ...paymasterConfig,
      address: config.paymasterAddress
    };

    const result = await prepareUserOperation(
      txs,
      cfgFromCode.ownerPublicAddress,
      cfgFromCode.jsonRpcNodeProvider,
      cfgFromCode.bundlerUrl,
      cfgFromCode.entryPointAddress,
      cfgFromCode.chainId,
      paymasterSigner,
      dynamicPaymasterConfig,
      timeConfig
    );

    const minimal = toMinimalDecimal(result.userOperation);
    preparedUserOp = minimal;
    const preparedPayload = {
      chainId: String(cfgFromCode.chainId),
      userOperation: minimal,
      targetWalletAddress: recipient,
      amountEth: amount,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(PREPARED_PATH, JSON.stringify(preparedPayload, null, 2));
    logs.push({ step: 'prepare', level: 'success', message: 'Prepared' });
    logs.push({ step: 'prepare', level: 'info', message: `Saved ${path.basename(PREPARED_PATH)}`, 
      meta: { path: PREPARED_PATH, fileName: path.basename(PREPARED_PATH), content: readText(PREPARED_PATH) } });

    // SPONSOR
    if (!config.paymasterServiceUrl) throw new Error('PAYMASTER_SERVICE_URL not set in .env');
    const sponsorUrl = `${config.paymasterServiceUrl.replace(/\/+$/, '')}/user-operation/sponsor`;
    const resp = await fetch(sponsorUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chainId: String(cfgFromCode.chainId), userOperation: preparedUserOp })
    });
    if (!resp.ok) throw new Error(`Sponsor service ${resp.status}: ${await resp.text()}`);
    const sponsorJson = await resp.json() as any;
    const paymasterData =
      sponsorJson.paymasterData ||
      sponsorJson.result?.paymasterData ||
      sponsorJson.userOperation?.paymasterData;
    if (!paymasterData || typeof paymasterData !== 'string' || !paymasterData.startsWith('0x')) {
      throw new Error('Sponsor response missing valid paymasterData');
    }

    // Decode time window
    const dataWithoutPrefix = paymasterData.slice(2);
    
    const validAfterHex = dataWithoutPrefix.slice(0, 12);
    const validUntilHex = dataWithoutPrefix.slice(12, 24);
    
    const validUntil = parseInt(validUntilHex, 16);
    const validAfter = parseInt(validAfterHex, 16);
    const validUntilDate = new Date(validUntil * 1000).toISOString();
    const validAfterDate = new Date(validAfter * 1000).toISOString();

    const selectedPolicy = sponsorJson.selectedPolicy || sponsorJson.result?.selectedPolicy;
    const acceptedRule = sponsorJson.acceptedRule || sponsorJson.result?.acceptedRule;

    const merged = { ...preparedUserOp, paymasterData };
    sponsoredUserOp = merged;
    const sponsoredPayload = {
      chainId: String(cfgFromCode.chainId),
      userOperation: merged,
      targetWalletAddress: recipient,
      amountEth: amount,
      selectedPolicy,
      acceptedRule,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(SPONSORED_PATH, JSON.stringify(sponsoredPayload, null, 2));
    logs.push({ step: 'sponsor', level: 'success', message: 'Sponsored' });
    
    logs.push({ step: 'sponsor', level: 'info', message: `Valid from: ${validAfterDate} to ${validUntilDate}` });
    
    logs.push({ step: 'sponsor', level: 'info', message: `Saved ${path.basename(SPONSORED_PATH)}`,
      meta: { path: SPONSORED_PATH, fileName: path.basename(SPONSORED_PATH), content: readText(SPONSORED_PATH) } });

    // SIGN
    smartAccountInstance = SafeAccount.initializeNewAccount([cfgFromCode.ownerPublicAddress]);
    const normalized = fromMinimalToNormalized(sponsoredUserOp);
    
    const signature = await signUserOperation(
      normalized,
      smartAccountInstance,
      cfgFromCode.ownerPrivateKey,
      cfgFromCode.chainId
    );
    
    const signed = { ...sponsoredUserOp, signature };
    signedUserOp = signed;
    const signedPayload = {
      chainId: String(cfgFromCode.chainId),
      userOperation: signed,
      targetWalletAddress: recipient,
      amountEth: amount,
      meta: { savedAt: new Date().toISOString() }
    };
    writeText(SIGNED_PATH, JSON.stringify(signedPayload, null, 2));
    logs.push({ step: 'sign', level: 'success', message: 'Signed' });
    logs.push({ step: 'sign', level: 'info', message: `Saved ${path.basename(SIGNED_PATH)}`,
      meta: { path: SIGNED_PATH, fileName: path.basename(SIGNED_PATH), content: readText(SIGNED_PATH) } });

    // SEND
    const helper = sendUserOperation as unknown as (
      uo: any,
      smartAccount: any,
      bundlerUrl: string,
      targetWalletAddress?: string
    ) => Promise<{ userOperationHash: string; receipt: any }>;

    // helperResult now contains the hash and the receipt
    const helperResult = await helper(fromMinimalToNormalized(signedUserOp), smartAccountInstance, cfgFromCode.bundlerUrl, recipient);

    const userOpHash = helperResult.userOperationHash;
    // Handle nested receipt object
    const receipt = helperResult.receipt?.receipt || helperResult.receipt; 

    const txHash = receipt?.transactionHash;
    const blockNumber = receipt?.blockNumber?.toString();
    const gasUsed = receipt?.gasUsed?.toString();

    const sentSummary = { userOpHash, txHash, blockNumber, gasUsed, recipient, meta: { savedAt: new Date().toISOString() } };
    writeText(SENT_PATH, JSON.stringify(sentSummary, null, 2));

    // Generate explorer links
    const txLink = txHash ? getExplorerUrl(config.chainId, txHash) : undefined;
    const addressLink = recipient ? getExplorerUrl(config.chainId, undefined, recipient) : undefined;

    logs.push({ step: 'send', level: 'success', message: 'Sent' });
    logs.push({ step: 'send', level: 'info', message: `UserOpHash: ${userOpHash}` });
    logs.push({ step: 'send', level: 'info', message: `Tx hash: ${txHash}` });
    logs.push({ step: 'send', level: 'info', message: `Block: ${blockNumber}` });
    logs.push({ step: 'send', level: 'info', message: `Gas used: ${gasUsed}` });
    logs.push({ step: 'send', level: 'info', message: `Saved ${path.basename(SENT_PATH)}`,
      meta: { path: SENT_PATH, fileName: path.basename(SENT_PATH), content: readText(SENT_PATH) } });
      
    // Add explorer links to the logs array
    if (txLink) {
      logs.push({ level: 'info', step: 'send', message: `View transaction: ${txLink}` });
    }
    if (addressLink) {
      logs.push({ level: 'info', step: 'send', message: `View recipient: ${addressLink}` });
    }

    // Clear state
    preparedUserOp = null; 
    sponsoredUserOp = null; 
    signedUserOp = null; 
    smartAccountInstance = null; 
    lastRecipient = null; 
    lastAmountEth = null;

    res.json({ 
      success: true, 
      userOpHash, 
      txHash, 
      blockNumber, 
      gasUsed,
      explorerLinks: {
        transaction: txLink,
        recipient: addressLink
      },
      logs 
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
      logs: [{ step: 'error', level: 'error', message: `Failed: ${error.message}` }]
    });
  }
});

app.listen(PORT, () => {
  console.log(`Backend server running on http://localhost:${PORT}`);
  console.log(`API endpoints available:`);
  console.log(`  GET  /api/config`);
  console.log(`  POST /api/config`);
  console.log(`  POST /api/prepare`);
  console.log(`  POST /api/sponsor`);
  console.log(`  POST /api/sign`);
  console.log(`  POST /api/send`);
  console.log(`  POST /api/execute-all`);
  console.log(`  GET  /api/files/:name`);
  console.log(`  GET  /api/health`);
});
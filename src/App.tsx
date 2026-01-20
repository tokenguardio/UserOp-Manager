import React, { useState, useEffect, useRef } from 'react';
import { Settings, FileText, CheckCircle, Circle, AlertCircle, Loader, ChevronDown, ChevronRight, Layers } from 'lucide-react';

interface Config {
  CHAIN_ID: string;
  BUNDLER_URL: string;
  JSON_RPC_NODE_PROVIDER: string;
  PUBLIC_ADDRESS: string;
  PRIVATE_KEY: string;
  ENTRYPOINT_ADDRESS: string;
  PAYMASTER_ADDRESS: string;
  PAYMASTER_SIGNER_PK: string;
  PAYMASTER_SERVICE_URL?: string;
}

type Status = 'pending' | 'running' | 'success' | 'error';

interface StepStatus {
  prepare: Status;
  sponsor: Status;
  sign: Status;
  send: Status;
}

type LogLevel = 'info' | 'success' | 'warning' | 'error' | 'debug';
interface LogEntry {
  timestamp: string;
  step: string;
  level: LogLevel;
  message: string;
  meta?: { path?: string; fileName?: string; content?: string | null; [k: string]: any };
}

const API_BASE = '/api';
const nowClock = () => new Date().toLocaleTimeString();

function normalizeLevel(l: any): LogLevel {
  if (l === 'warn') return 'warning';
  if (l === 'success' || l === 'error' || l === 'warning' || l === 'info' || l === 'debug') return l;
  return 'info';
}
function msSince(t?: number) {
  if (!t) return '—';
  return String(Math.round(Math.max(0, performance.now() - t)));
}

const UserOpManager = () => {
  const [showSettings, setShowSettings] = useState(false);
  const [config, setConfig] = useState<Config | null>(null);
  const [recipient, setRecipient] = useState('0x0554D23760652a4F3b8bD3a2fFFcb5FFc718502c');
  const [amount, setAmount] = useState('0.0001');
  const [stepStatus, setStepStatus] = useState<StepStatus>({
    prepare: 'pending',
    sponsor: 'pending',
    sign: 'pending',
    send: 'pending'
  });
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [txHash, setTxHash] = useState('');
  const [userOpHash, setUserOpHash] = useState('');
  const [error, setError] = useState('');

  const tRef = useRef<{ prepare?: number; sponsor?: number; sign?: number; send?: number; all?: number }>({});

  // Config load/save
  const loadConfig = async () => {
    try {
      const r = await fetch(`${API_BASE}/config`);
      const data = await r.json();
      if (data.success) setConfig(data.config);
    } catch (e: any) {
      addLog('error', 'system', `Failed to load config: ${e.message}`);
    }
  };
  const saveConfig = async (newConfig: Config) => {
    try {
      const r = await fetch(`${API_BASE}/config`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newConfig)
      });
      const data = await r.json();
      if (data.success) {
        setConfig(newConfig);
        addLog('success', 'settings', 'Configuration saved successfully');
      } else {
        throw new Error(data.error || 'Save failed');
      }
    } catch (e: any) {
      addLog('error', 'settings', `Failed to save config: ${e.message}`);
    }
  };

  // Logs
  const addLog = (level: LogLevel, step: string, message: string, meta?: LogEntry['meta']) => {
    setLogs(prev => [...prev, { timestamp: nowClock(), step, level, message, meta }]);
  };

  const resetAll = () => {
    setStepStatus({ prepare: 'pending', sponsor: 'pending', sign: 'pending', send: 'pending' });
    setLogs([]);
    setTxHash(''); setUserOpHash(''); setError('');
    tRef.current = {};
  };

  // Actions
  const executePrepare = async () => {
    resetAll();
    setStepStatus(s => ({ ...s, prepare: 'running' }));
    tRef.current.prepare = performance.now();
    addLog('info', 'prepare', 'Starting user operation preparation…', { recipient, amount });

    try {
      const r = await fetch(`${API_BASE}/prepare`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient, amount })
      });
      const data = await r.json();
      if (!data.success) throw new Error(data.error || 'Preparation failed');

      if (Array.isArray(data.logs)) data.logs.forEach((log: any) =>
        addLog(normalizeLevel(log.level), log.step || 'prepare', log.message, log.meta)
      );

      addLog('success', 'prepare', `Prepared successfully (${msSince(tRef.current.prepare)} ms)`);
      setStepStatus(s => ({ ...s, prepare: 'success' }));
    } catch (e: any) {
      addLog('error', 'prepare', `Failed to prepare: ${e.message}`);
      setError(e.message);
      setStepStatus(s => ({ ...s, prepare: 'error' }));
    }
  };

  const executeSponsor = async () => {
    if (stepStatus.prepare !== 'success') {
      addLog('error', 'sponsor', 'Cannot sponsor: please Prepare first');
      return;
    }
    setStepStatus(s => ({ ...s, sponsor: 'running' }));
    tRef.current.sponsor = performance.now();
    addLog('info', 'sponsor', 'Requesting paymaster sponsorship…');

    try {
      const r = await fetch(`${API_BASE}/sponsor`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const data = await r.json();
      if (!data.success) throw new Error(data.error || 'Sponsor failed');

      if (Array.isArray(data.logs)) data.logs.forEach((log: any) =>
        addLog(normalizeLevel(log.level), log.step || 'sponsor', log.message, log.meta)
      );

      addLog('success', 'sponsor', `Sponsored successfully (${msSince(tRef.current.sponsor)} ms)`);
      setStepStatus(s => ({ ...s, sponsor: 'success' }));
    } catch (e: any) {
      addLog('error', 'sponsor', `Failed to sponsor: ${e.message}`);
      setError(e.message);
      setStepStatus(s => ({ ...s, sponsor: 'error' }));
    }
  };

  const executeSign = async () => {
    if (stepStatus.sponsor !== 'success') {
      addLog('error', 'sign', 'Cannot sign: please Sponsor first');
      return;
    }
    setStepStatus(s => ({ ...s, sign: 'running' }));
    tRef.current.sign = performance.now();
    addLog('info', 'sign', 'Starting user operation signing…');

    try {
      const r = await fetch(`${API_BASE}/sign`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const data = await r.json();
      if (!data.success) throw new Error(data.error || 'Signing failed');

      if (Array.isArray(data.logs)) data.logs.forEach((log: any) =>
        addLog(normalizeLevel(log.level), log.step || 'sign', log.message, log.meta)
      );

      addLog('success', 'sign', `Signed successfully (${msSince(tRef.current.sign)} ms)`);
      setStepStatus(s => ({ ...s, sign: 'success' }));
    } catch (e: any) {
      addLog('error', 'sign', `Failed to sign: ${e.message}`);
      setError(e.message);
      setStepStatus(s => ({ ...s, sign: 'error' }));
    }
  };

  const executeSend = async () => {
    if (stepStatus.sign !== 'success') {
      addLog('error', 'send', 'Cannot send: please Sign first');
      return;
    }
    setStepStatus(s => ({ ...s, send: 'running' }));
    tRef.current.send = performance.now();
    addLog('info', 'send', 'Sending user operation to bundler…');

    try {
      const r = await fetch(`${API_BASE}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const data = await r.json();
      if (!data.success) throw new Error(data.error || 'Send failed');

      if (Array.isArray(data.logs)) data.logs.forEach((log: any) =>
        addLog(normalizeLevel(log.level), log.step || 'send', log.message, log.meta)
      );

      setUserOpHash(data.userOpHash || '');
      setTxHash(data.txHash || '');
      addLog('success', 'send', `Send complete (${msSince(tRef.current.send)} ms)`, { userOpHash: data.userOpHash, txHash: data.txHash });
      setStepStatus(s => ({ ...s, send: 'success' }));
    } catch (e: any) {
      addLog('error', 'send', `Failed to send: ${e.message}`);
      setError(e.message);
      setStepStatus(s => ({ ...s, send: 'error' }));
    }
  };

  const executeAll = async () => {
    resetAll();
    tRef.current.all = performance.now();
    addLog('info', 'workflow', 'Execute all: Prepare → Sponsor → Sign → Send', { recipient, amount });

    try {
      const r = await fetch(`${API_BASE}/execute-all`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient, amount })
      });
      const data = await r.json();

      if (!data.success) throw new Error(data.error || 'Execution failed');

      setStepStatus({ prepare: 'success', sponsor: 'success', sign: 'success', send: 'success' });

      if (Array.isArray(data.logs)) data.logs.forEach((log: any) =>
        addLog(normalizeLevel(log.level), log.step || 'workflow', log.message, log.meta)
      );

      setUserOpHash(data.userOpHash || '');
      setTxHash(data.txHash || '');
      addLog('success', 'workflow', `Workflow completed (${msSince(tRef.current.all)} ms)`, { userOpHash: data.userOpHash, txHash: data.txHash });
    } catch (e: any)
{
      addLog('error', 'workflow', `Failed: ${e.message}`);
      setError(e.message);
      setStepStatus({ prepare: 'error', sponsor: 'error', sign: 'error', send: 'error' });
    }
  };

  useEffect(() => { loadConfig(); }, []);

  const getStepIcon = (status: Status) => {
    switch (status) {
      case 'running': return <Loader className="w-5 h-5 animate-spin text-blue-400" />;
      case 'success': return <CheckCircle className="w-5 h-5 text-green-400" />;
      case 'error': return <AlertCircle className="w-5 h-5 text-red-400" />;
      default: return <Circle className="w-5 h-5 text-gray-600" />;
    }
  };
  const getLogColor = (level: LogLevel) => {
    switch (level) {
      case 'success': return 'text-green-400';
      case 'error': return 'text-red-400';
      case 'warning': return 'text-yellow-400';
      case 'debug': return 'text-gray-500';
      default: return 'text-gray-300';
    }
  };

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 p-6">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-white mb-2 flex items-center gap-3">
              <Layers className="w-8 h-8 text-blue-400" />
              UserOp Manager
            </h1>
            <p className="text-gray-400">Prepare, sponsor, sign, and send user operations (v0.7)</p>
          </div>
          <button
            onClick={() => setShowSettings(!showSettings)}
            className="flex items-center gap-2 px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded-lg transition-colors border border-gray-700"
          >
            <Settings className="w-5 h-5" />
            Settings
          </button>
        </div>

        {/* Settings */}
        {showSettings && config && (
          <div className="bg-gray-900 border border-gray-800 rounded-lg p-6 mb-6">
            <h2 className="text-xl font-semibold mb-4">Configuration</h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[
                'CHAIN_ID',
                'JSON_RPC_NODE_PROVIDER',
                'BUNDLER_URL',
                'ENTRYPOINT_ADDRESS',
                'PAYMASTER_ADDRESS',
                'PAYMASTER_SERVICE_URL',
                'PUBLIC_ADDRESS',
                'PRIVATE_KEY',
                'PAYMASTER_SIGNER_PK',
              ]
              .filter(key => key in config) // Only show keys that exist in config
              .map((key) => (
                <div key={key}>
                  <label className="block text-sm font-medium text-gray-400 mb-1">
                    {key.replace(/_/g, ' ')}
                  </label>
                  <input
                    type={key.includes('PRIVATE') || key.includes('PK') ? 'password' : 'text'}
                    value={(config as any)[key] ?? ''}
                    onChange={(e) => setConfig({ ...(config as Config), [key]: e.target.value } as Config)}
                    className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                  />
                </div>
              ))}
            </div>
            
            <button
              onClick={() => saveConfig(config as Config)}
              className="mt-4 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
            >
              Save Configuration
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column */}
          <div className="lg:col-span-1 space-y-6">
            {/* Transaction */}
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
              <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
                <FileText className="w-5 h-5" />
                Transaction Details
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-400 mb-1">Recipient Address</label>
                  <input
                    type="text"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    placeholder="0x..."
                    className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-400 mb-1">Amount (ETH)</label>
                  <input
                    type="text"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.001"
                    className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>
            </div>

            {/* Progress */}
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
              <h2 className="text-lg font-semibold mb-4">Progress</h2>
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  {getStepIcon(stepStatus.prepare)}
                  <span className={stepStatus.prepare === 'success' ? 'text-green-400' : 'text-gray-400'}>1. Prepare</span>
                </div>
                <div className="flex items-center gap-3">
                  {getStepIcon(stepStatus.sponsor)}
                  <span className={stepStatus.sponsor === 'success' ? 'text-green-400' : 'text-gray-400'}>2. Sponsor</span>
                </div>
                <div className="flex items-center gap-3">
                  {getStepIcon(stepStatus.sign)}
                  <span className={stepStatus.sign === 'success' ? 'text-green-400' : 'text-gray-400'}>3. Sign</span>
                </div>
                <div className="flex items-center gap-3">
                  {getStepIcon(stepStatus.send)}
                  <span className={stepStatus.send === 'success' ? 'text-green-400' : 'text-gray-400'}>4. Send</span>
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6">
              <h2 className="text-lg font-semibold mb-4">Actions</h2>
              <div className="space-y-2">
                <button
                  onClick={executePrepare}
                  disabled={stepStatus.prepare === 'running'}
                  className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  {stepStatus.prepare === 'running' && <Loader className="w-4 h-4 animate-spin" />}
                  Prepare
                </button>
                <button
                  onClick={executeSponsor}
                  disabled={stepStatus.sponsor === 'running' || stepStatus.prepare !== 'success'}
                  className="w-full px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  {stepStatus.sponsor === 'running' && <Loader className="w-4 h-4 animate-spin" />}
                  Sponsor (Paymaster)
                </button>
                <button
                  onClick={executeSign}
                  disabled={stepStatus.sign === 'running' || stepStatus.sponsor !== 'success'}
                  className="w-full px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  {stepStatus.sign === 'running' && <Loader className="w-4 h-4 animate-spin" />}
                  Sign
                </button>
                <button
                  onClick={executeSend}
                  disabled={stepStatus.send === 'running' || stepStatus.sign !== 'success'}
                  className="w-full px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  {stepStatus.send === 'running' && <Loader className="w-4 h-4 animate-spin" />}
                  Send
                </button>
                <div className="border-t border-gray-700 pt-2 mt-2">
                  <button
                    onClick={executeAll}
                    disabled={Object.values(stepStatus).some(s => s === 'running')}
                    className="w-full px-4 py-2 bg-gradient-to-r from-blue-600 to-green-600 hover:from-blue-700 hover:to-green-700 disabled:from-gray-700 disabled:to-gray-700 disabled:cursor-not-allowed rounded-lg transition-colors font-semibold"
                  >
                    Execute All Steps
                  </button>
                </div>
              </div>
            </div>

            {/* Success */}
            {(userOpHash || txHash) && (
              <div className="bg-gray-900 border border-green-800 rounded-lg p-6">
                <h2 className="text-lg font-semibold mb-3 text-green-400">Success</h2>
                <div className="space-y-2 text-sm">
                  {userOpHash && (
                    <div>
                      <span className="text-gray-400">UserOp Hash:</span>
                      <p className="text-gray-200 font-mono text-xs break-all">{userOpHash}</p>
                    </div>
                  )}
                  {txHash && (
                    <div>
                      <span className="text-gray-400">Transaction Hash:</span>
                      <p className="text-gray-200 font-mono text-xs break-all">{txHash}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Error */}
            {error && (
              <div className="bg-gray-900 border border-red-800 rounded-lg p-6">
                <h2 className="text-lg font-semibold mb-3 text-red-400">Error</h2>
                <p className="text-sm text-gray-300">{error}</p>
              </div>
            )}
          </div>

          {/* Right Column - Logs */}
          <div className="lg:col-span-2">
            <div className="bg-gray-900 border border-gray-800 rounded-lg p-6 h-full">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-lg font-semibold">Output Logs</h2>
                <button
                  onClick={resetAll}
                  className="px-3 py-1 text-sm bg-gray-800 hover:bg-gray-700 rounded transition-colors"
                >
                  Clear
                </button>
              </div>
              <div className="bg-gray-950 rounded-lg p-4 h-[600px] overflow-y-auto font-mono text-sm">
                {logs.length === 0 ? (
                  <div className="text-gray-500 text-center py-8">
                    No logs yet. Start by preparing a user operation.
                  </div>
                ) : (
                  <div className="space-y-1">
                    {logs.map((log, idx) => (
                      <LogRow 
                        key={idx} 
                        entry={log} 
                        getLogColor={getLogColor}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="mt-6 p-4 bg-yellow-900/20 border border-yellow-800/50 rounded-lg">
          <p className="text-yellow-400 text-sm flex items-center gap-2">
            <AlertCircle className="w-4 h-4" />
            <strong>Security Warning:</strong> Localhost only. Never expose private keys publicly.
          </p>
        </div>
      </div>
    </div>
  );
};

const LogRow: React.FC<{ 
  entry: LogEntry; 
  getLogColor: (l: LogLevel) => string;
}> = ({ entry, getLogColor }) => {
  const [showDetails, setShowDetails] = useState(false);
  
  // Check if message contains JSON
  const hasJsonInMessage = entry.message.includes('{') && entry.message.includes('}');
  const hasMetaDetails = !!entry.meta && (entry.meta.content || Object.keys(entry.meta).length > 0);
  
  // Extract JSON data and format header message
  const getFormattedMessage = () => {
    if (!hasJsonInMessage) return { header: entry.message, json: null };

    try {
      const jsonMatch = entry.message.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const jsonData = JSON.parse(jsonMatch[0]);
        const beforeJson = entry.message.substring(0, jsonMatch.index).trim();
        
        // Build custom header: "message: failedRules.reason"
        let header = beforeJson;
        if (jsonData.message) {
          header = jsonData.message;
        }
        
        // Try to find the reason from nested failedRules
        if (jsonData.details && Array.isArray(jsonData.details)) {
          const firstDetail = jsonData.details[0];
          if (firstDetail && firstDetail.failedRules && Array.isArray(firstDetail.failedRules)) {
            const firstFailedRule = firstDetail.failedRules[0];
            if (firstFailedRule && firstFailedRule.reason) {
              header = `${header}: ${firstFailedRule.reason}`;
            }
          }
        }
        
        return { header, json: jsonData };
      }
    } catch (e) {
      // Not valid JSON, return original
    }
    
    return { header: entry.message, json: null };
  };

  const { header, json } = getFormattedMessage();

  return (
    <div className="flex flex-col hover:bg-gray-900/30 p-1 rounded transition-colors">
      <div className="flex gap-3 items-start">
        <span className="text-gray-600 shrink-0 text-xs">{entry.timestamp}</span>
        <span className="text-gray-500 shrink-0 text-xs font-semibold">[{entry.step}]</span>
        <div className={`${getLogColor(entry.level)} flex-1`}>
          {header}
        </div>
        {(json || hasMetaDetails) && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowDetails(!showDetails);
            }}
            className="ml-2 text-xs text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 shrink-0"
            title="Show details"
          >
            {showDetails ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            details
          </button>
        )}
      </div>
      {showDetails && (
        <div className="mt-1 ml-[8.5rem]">
          {json && (
            <pre className="text-xs text-gray-300 bg-gray-900 border border-gray-800 rounded p-2 overflow-auto mb-2">
              {JSON.stringify(json, null, 2)}
            </pre>
          )}
          {entry.meta && (
            <pre className="text-xs text-gray-300 bg-gray-900 border border-gray-800 rounded p-2 overflow-auto">
              {typeof entry.meta.content === 'string' ? entry.meta.content : JSON.stringify(entry.meta, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

export default UserOpManager;
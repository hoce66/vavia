import { isConnected, requestAccess, getNetworkDetails, signMessage, signTransaction } from '@stellar/freighter-api';
import {
  Address, BASE_FEE, Contract, Networks, TransactionBuilder,
  nativeToScVal, scValToNative, rpc, xdr,
} from '@stellar/stellar-sdk';

// New campaigns use the 30-combination contract. Campaigns created
// before it keep their locked funds on the legacy contract; each
// campaign row names its own contract address and chain calls use it.
export const LEGACY_CONTRACT_ID = 'CD7IMYVQFPSHZHR3URCO6A6GPBB6DZRZA5VVKL6DJO4APVWCSLHMFOLA';
export const CONTRACT_ID = 'CBHUEQVUBMTWMPFB2RWWVBMPNNP55K6NNRGYQ7E4Q76TCQB4VXBRH6UO';
// Testnet dispute referee for website-created campaigns. Must match the
// backend default so the page and the contract name the same arbiter.
export const DEFAULT_ARBITER = 'GCO6ULXBOCAKW2WCOXLWE5CHMJIRGWAV5O3JAUHEFYACY4KG6KSH2C6O';
export const PRODUCTION_BPS = 6000;
export const REVIEW_SECS = 7 * 86_400;
export const SHIP_SECS = 14 * 86_400;
export const MAX_VARIANTS = 30;

export const STROOPS_PER_XLM = 10_000_000n;
// Exact decimal to stroops. Floats would let the signed total drift from
// the shown total, so money enters the contract only through here.
export function xlmToStroops(value: string | number): bigint | null {
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, '0'));
}
export function fmtStroops(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_XLM;
  const frac = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole.toLocaleString('en-US')}.${frac}` : whole.toLocaleString('en-US');
}
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const PASSPHRASE = Networks.TESTNET;
const server = new rpc.Server(RPC_URL);

// Thrown only after a signed transaction may have reached the
// network. Callers must not retry the money action blindly.
export class UnknownTransactionOutcomeError extends Error {
  hash?: string;
  constructor(message: string, hash?: string) { super(message); this.name = 'UnknownTransactionOutcomeError'; this.hash = hash; }
}

export type WalletState = { address: string; network: string } | null;

export async function connectWallet(): Promise<WalletState> {
  const conn = await isConnected();
  if (!conn.isConnected) throw new Error('Varial is not installed in this browser. Install the Varial extension, switch it to Stellar Testnet, then tap Connect Varial again.');
  const access = await requestAccess();
  if (access.error) throw new Error(access.error.message || 'Wallet access was declined.');
  const details = await getNetworkDetails();
  if (details.error) throw new Error(details.error.message || 'Could not read the wallet network.');
  if (details.networkPassphrase !== PASSPHRASE) {
    throw new Error('Switch Varial to Stellar Testnet, then connect again. Vavia never signs on another network here.');
  }
  return { address: access.address, network: details.network };
}

async function assertTestnet() {
  const details = await getNetworkDetails();
  if (details.error || details.networkPassphrase !== PASSPHRASE) {
    throw new Error('Varial is not on Stellar Testnet. Nothing was signed.');
  }
}

export type LiveAction =
  | 'contribute' | 'claim_refund' | 'release_production' | 'confirm_received'
  | 'cancel_contribution' | 'cancel_campaign' | 'dispute'
  | 'release_final' | 'finalize_failed';

function argsFor(action: LiveAction, address: string, campaignId: number, variantId: number, qty: number) {
  const who = new Address(address).toScVal();
  const id = nativeToScVal(BigInt(campaignId), { type: 'u64' });
  switch (action) {
    case 'contribute':
      return [who, id, nativeToScVal(variantId, { type: 'u32' }), nativeToScVal(qty, { type: 'u32' })];
    case 'release_final':
    case 'finalize_failed':
      return [id];
    default:
      return [who, id];
  }
}

// Spendable native balance in stroops: Horizon balance minus
// liabilities and the Stellar minimum reserve. An empty or
// underfunded wallet must be stopped before Varial is asked to sign,
// never discovered from a failed simulation.
export async function readSpendableBalance(address: string): Promise<bigint> {
  const res = await fetch(`https://horizon-testnet.stellar.org/accounts/${encodeURIComponent(address)}`);
  if (res.status === 404) return 0n;
  if (!res.ok) throw new Error('Could not read your testnet wallet balance. Nothing was signed.');
  const account = await res.json() as {
    balances?: Array<{ asset_type?: string; balance?: string; buying_liabilities?: string; selling_liabilities?: string }>;
    subentry_count?: number; num_sponsoring?: number; num_sponsored?: number;
  };
  const native = account.balances?.find((b) => b.asset_type === 'native');
  if (!native) return 0n;
  const stroops = (v?: string) => xlmToStroops(v || '0') ?? 0n;
  const entries = 2 + (account.subentry_count || 0)
    + (account.num_sponsoring || 0) - (account.num_sponsored || 0);
  const reserve = BigInt(Math.max(0, entries)) * (STROOPS_PER_XLM / 2n);
  const spendable = stroops(native.balance) - stroops(native.buying_liabilities)
    - stroops(native.selling_liabilities) - reserve;
  return spendable > 0n ? spendable : 0n;
}

async function invokeContract(
  fn: string, address: string, args: xdr.ScVal[], expectedSpendStroops = 0n,
  contractAddress: string = CONTRACT_ID,
): Promise<{ hash: string; result: unknown }> {
  await assertTestnet();
  const account = await server.getAccount(address);
  const contract = new Contract(contractAddress);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(contract.call(fn, ...args))
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx); // simulation gate: rejects before signing
  const MAX_FEE_STROOPS = 10_000_000; // 1 XLM hard cap, shown to the user before signing
  if (Number(prepared.fee) > MAX_FEE_STROOPS) {
    throw new Error(`Prepared network fee ${prepared.fee} stroops exceeds the 1 XLM cap. Nothing was signed.`);
  }
  // Last gate before signing: the wallet must cover the locked amount
  // plus the actual prepared fee, on top of its minimum reserve.
  const spendable = await readSpendableBalance(address);
  const needed = expectedSpendStroops + BigInt(prepared.fee);
  if (spendable < needed) {
    throw new Error(`Insufficient testnet balance: this needs ${fmtStroops(needed)} XLM including the network fee, but only ${fmtStroops(spendable)} XLM is spendable. Top up testnet XLM first. Nothing was signed.`);
  }
  const signed = await signTransaction(prepared.toXDR(), { networkPassphrase: PASSPHRASE, address });
  if (signed.error) throw new Error(signed.error.message || 'Signing was declined. Nothing was submitted.');
  const signedTx = TransactionBuilder.fromXDR(signed.signedTxXdr, PASSPHRASE);
  // Compare XDR, not JSON: an XDR round trip turns functionName from a
  // string into a Buffer, so JSON equality rejects every signed Soroban
  // transaction. Host function plus auth root invocations are what the
  // user reviewed; signatures and auth expiry may legitimately change.
  const callOf = (tx: typeof prepared) => {
    const op = tx.operations[0] as { func?: { toXDR: (f: string) => string }; auth?: Array<{ rootInvocation: () => { toXDR: (f: string) => string } }> };
    return [op.func?.toXDR('base64') || '', ...(op.auth || []).map((e) => e.rootInvocation().toXDR('base64'))].join('|');
  };
  if ('innerTransaction' in signedTx || signedTx.source !== prepared.source || signedTx.operations.length !== 1
      || callOf(signedTx as typeof prepared) !== callOf(prepared)
      || Number(signedTx.fee) > MAX_FEE_STROOPS) {
    throw new Error('Signed transaction does not match the reviewed transaction. Nothing was submitted.');
  }
  let sent;
  try { sent = await server.sendTransaction(signedTx); }
  catch { throw new UnknownTransactionOutcomeError('The signed transaction may have reached Stellar, but the network reply was lost. Do not sign again until its status is checked.'); }
  if (sent.status === 'ERROR') throw new Error('The network rejected the transaction. Nothing was settled.');
  for (let i = 0; i < 30; i += 1) {
    let got;
    try { got = await server.getTransaction(sent.hash); }
    catch { throw new UnknownTransactionOutcomeError(`Submitted, but confirmation could not be read. Do not sign again until this hash is checked: ${sent.hash}`, sent.hash); }
    if (got.status === 'SUCCESS') {
      return { hash: sent.hash, result: got.returnValue ? scValToNative(got.returnValue) : null };
    }
    if (got.status === 'FAILED') throw new Error('The transaction failed on testnet. Check the hash on the explorer.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new UnknownTransactionOutcomeError(`Submitted but not confirmed yet. Do not sign again until this hash is checked: ${sent.hash}`, sent.hash);
}

export async function readTransactionStatus(hash: string): Promise<'SUCCESS' | 'FAILED' | 'NOT_FOUND' | 'UNKNOWN'> {
  try {
    const got = await server.getTransaction(hash);
    return got.status === 'SUCCESS' || got.status === 'FAILED' || got.status === 'NOT_FOUND' ? got.status : 'UNKNOWN';
  } catch { return 'UNKNOWN'; }
}

export async function invokeLive(
  action: LiveAction, address: string, campaignId: number, variantId = 0, qty = 1,
  contractAddress: string = CONTRACT_ID,
): Promise<{ hash: string; result: unknown }> {
  return invokeContract(action, address, argsFor(action, address, campaignId, variantId, qty), 0n, contractAddress);
}

export type OnChainVariant = { priceStroops: bigint; maxUnits: number };
export type CreateCampaignInput = {
  seller: string;
  variants: OnChainVariant[];
  minUnits: number; minRaisedStroops: bigint;
  maxUnits: number; maxRaisedStroops: bigint;
  deadline: number; // unix seconds
  termsHash: Uint8Array; // 32 bytes, hash only, no personal data on-chain
  shippingFlatStroops: bigint;
};

// Creates the campaign on-chain first. The returned id is the contract
// campaign id from the transaction result; only then may the caller save
// the backend page pointing at it.
export async function createCampaignOnChain(
  input: CreateCampaignInput,
): Promise<{ hash: string; contractCampaignId: number }> {
  if (input.variants.length < 1 || input.variants.length > MAX_VARIANTS) {
    throw new Error(`A campaign needs 1 to ${MAX_VARIANTS} variants.`);
  }
  if (input.seller === DEFAULT_ARBITER) {
    throw new Error('This wallet is the default dispute referee, so it cannot also be the seller. Connect a different seller wallet.');
  }
  if (input.termsHash.length !== 32) throw new Error('Terms hash must be 32 bytes.');
  const variantVal = (v: OnChainVariant) => xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('max_units'), val: nativeToScVal(v.maxUnits, { type: 'u32' }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('price'), val: nativeToScVal(v.priceStroops, { type: 'i128' }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('sold_units'), val: nativeToScVal(0, { type: 'u32' }) }),
  ]);
  const args = [
    new Address(input.seller).toScVal(),
    new Address(DEFAULT_ARBITER).toScVal(),
    // Supplier is the seller: None pays production to the seller, while
    // Some(seller) is rejected as SameParty by the contract.
    xdr.ScVal.scvVoid(),
    xdr.ScVal.scvVec(input.variants.map(variantVal)),
    nativeToScVal(input.minUnits, { type: 'u32' }),
    nativeToScVal(input.minRaisedStroops, { type: 'i128' }),
    nativeToScVal(input.maxUnits, { type: 'u32' }),
    nativeToScVal(input.maxRaisedStroops, { type: 'i128' }),
    nativeToScVal(BigInt(input.deadline), { type: 'u64' }),
    nativeToScVal(PRODUCTION_BPS, { type: 'u32' }),
    nativeToScVal(BigInt(REVIEW_SECS), { type: 'u64' }),
    nativeToScVal(BigInt(SHIP_SECS), { type: 'u64' }),
    nativeToScVal(input.termsHash, { type: 'bytes' }),
    nativeToScVal(input.shippingFlatStroops, { type: 'i128' }),
  ];
  const { hash, result } = await invokeContract('create_campaign', input.seller, args);
  const id = typeof result === 'bigint' || typeof result === 'number' ? Number(result) : NaN;
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error(`Campaign created but its contract id could not be read. Keep this transaction hash and contact support before retrying: ${hash}`);
  }
  return { hash, contractCampaignId: id };
}

// One lock for the whole cart: qty per variant index, flat shipping
// charged once by the contract. Returns the stroops actually locked.
export async function contributeCart(
  buyer: string, contractCampaignId: number, qtys: number[], expectedSpendStroops = 0n,
  contractAddress: string = CONTRACT_ID,
): Promise<{ hash: string; lockedStroops: bigint | null }> {
  if (!qtys.length || qtys.length > MAX_VARIANTS || qtys.every((q) => q === 0)
      || qtys.some((q) => !Number.isInteger(q) || q < 0)) {
    throw new Error('Pick at least one variant quantity first.');
  }
  // Items are (variant_id, qty) tuples; zero lines are omitted because
  // the contract rejects a zero-quantity entry.
  const items = qtys.map((q, i) => ({ i, q })).filter((l) => l.q > 0)
    .map((l) => xdr.ScVal.scvVec([
      nativeToScVal(l.i, { type: 'u32' }), nativeToScVal(l.q, { type: 'u32' }),
    ]));
  const args = [
    new Address(buyer).toScVal(),
    nativeToScVal(BigInt(contractCampaignId), { type: 'u64' }),
    xdr.ScVal.scvVec(items),
  ];
  const { hash, result } = await invokeContract('contribute_cart', buyer, args, expectedSpendStroops, contractAddress);
  const locked = typeof result === 'bigint' ? result
    : typeof result === 'number' ? BigInt(result) : null;
  return { hash, lockedStroops: locked };
}

export async function readCampaign(campaignId: number, source: string, contractAddress: string = CONTRACT_ID): Promise<Record<string, unknown>> {
  const account = await server.getAccount(source);
  const contract = new Contract(contractAddress);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(contract.call('get_campaign', nativeToScVal(BigInt(campaignId), { type: 'u64' })))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  if (!sim.result) throw new Error('No result from simulation.');
  return scValToNative(sim.result.retval) as Record<string, unknown>;
}

// Null when this wallet has no contribution yet. Used so a returning
// buyer is not shown flat shipping the contract will not charge again.
export async function readContribution(
  campaignId: number, buyer: string, contractAddress: string = CONTRACT_ID,
): Promise<Record<string, unknown> | null> {
  const account = await server.getAccount(buyer);
  const contract = new Contract(contractAddress);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(contract.call('get_contribution',
      nativeToScVal(BigInt(campaignId), { type: 'u64' }), new Address(buyer).toScVal()))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result) return null;
  return scValToNative(sim.result.retval) as Record<string, unknown>;
}

export async function contractHealth(): Promise<{ liveUntilLedger: number; latestLedger: number }> {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(CONTRACT_ID).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }));
  const res = await server.getLedgerEntries(key);
  const entry = res.entries[0];
  return { liveUntilLedger: entry?.liveUntilLedgerSeq ?? 0, latestLedger: res.latestLedger };
}

export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`;

function signatureBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    const clean = value.trim();
    if (/^[0-9a-fA-F]{128}$/.test(clean)) return Uint8Array.from(clean.match(/../g)!.map((x) => parseInt(x, 16)));
    return Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  }
  if (value && typeof value === 'object' && 'data' in value && Array.isArray((value as {data:unknown}).data)) {
    return Uint8Array.from((value as {data:number[]}).data);
  }
  throw new Error('Varial returned an unreadable signature.');
}

export async function signWalletMessage(message: string, address: string): Promise<{ base64: string; bytes: Uint8Array }> {
  await assertTestnet();
  const signed = await signMessage(message, { networkPassphrase: PASSPHRASE, address });
  if (signed.error || !signed.signedMessage) throw new Error(signed.error?.message || 'Message signing was declined.');
  if (signed.signerAddress && signed.signerAddress !== address) throw new Error('Varial signed with a different wallet.');
  const bytes = signatureBytes(signed.signedMessage);
  return { bytes, base64: btoa(String.fromCharCode(...bytes)) };
}

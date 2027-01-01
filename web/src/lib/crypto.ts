import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

export const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
export const fromB64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export type SellerKey = { privateKey: Uint8Array; publicKey: string; fingerprint: string };
export type EncryptedSurvey = {
  version: 1;
  algorithm: 'x25519-hkdf-sha256-aes-256-gcm';
  ephemeral_public_key: string;
  nonce: string;
  ciphertext: string;
  seller_key_fingerprint: string;
  mode: 'delivery' | 'pickup';
  pickup_hash?: string;
};

export const SELLER_KEY_VERSION = 2;
// Domain-separated signing message: a signature made for another
// origin, network, wallet, or key version cannot derive this key.
// Backward compatibility: surveys encrypted to a v1 public key need
// the legacy v1 message/key until the seller rotates the stored
// public key; new campaigns register the v2 key.
export function sellerKeyMessage(sellerAddress: string, origin = window.location.origin): string {
  return [
    'Vavia seller survey encryption key',
    `version: ${SELLER_KEY_VERSION}`,
    `origin: ${origin}`,
    'network: Stellar Testnet (Test SDF Network ; September 2015)',
    `address: ${sellerAddress}`,
    'purpose: derive the seller survey decryption key in this browser only',
  ].join('\n');
}
export const LEGACY_SELLER_KEY_MESSAGE = 'Vavia seller survey encryption key v1';

// Key lives in memory only, derived from a Freighter signature.
// The backend sees the X25519 public key, never the private key.
export function deriveSellerKey(signature: Uint8Array, sellerAddress: string, version = SELLER_KEY_VERSION): SellerKey {
  const privateKey = hkdf(sha256, signature, enc.encode(`vavia-seller-survey-v${version}`), enc.encode(sellerAddress), 32);
  const publicBytes = x25519.getPublicKey(privateKey);
  return {
    privateKey,
    publicKey: toB64(publicBytes),
    fingerprint: toHex(sha256(publicBytes)).slice(0, 32),
  };
}

async function aesKey(shared: Uint8Array, context: string) {
  const raw = hkdf(sha256, shared, enc.encode('vavia-survey-v1'), enc.encode(context), 32);
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSurveyForSeller(
  payload: Record<string, unknown>,
  sellerPublicKeyB64: string,
  sellerFingerprint: string,
  context: string,
  mode: 'delivery' | 'pickup',
  pickupCode = '',
): Promise<EncryptedSurvey> {
  const ephemeralPrivate = x25519.utils.randomPrivateKey();
  const ephemeralPublic = x25519.getPublicKey(ephemeralPrivate);
  const shared = x25519.getSharedSecret(ephemeralPrivate, fromB64(sellerPublicKeyB64));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(shared, context);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: enc.encode(context) as BufferSource },
    key,
    enc.encode(JSON.stringify(payload)) as BufferSource,
  ));
  return {
    version: 1,
    algorithm: 'x25519-hkdf-sha256-aes-256-gcm',
    ephemeral_public_key: toB64(ephemeralPublic),
    nonce: toB64(nonce),
    ciphertext: toB64(ciphertext),
    seller_key_fingerprint: sellerFingerprint,
    mode,
    ...(mode === 'pickup' ? { pickup_hash: toHex(sha256(enc.encode(`${context}:${pickupCode}`))) } : {}),
  };
}

export async function decryptSurveyAsSeller(
  encrypted: EncryptedSurvey,
  seller: SellerKey,
  context: string,
): Promise<Record<string, unknown>> {
  if (encrypted.seller_key_fingerprint !== seller.fingerprint) {
    throw new Error('This survey was encrypted for a different seller key.');
  }
  const shared = x25519.getSharedSecret(seller.privateKey, fromB64(encrypted.ephemeral_public_key));
  const key = await aesKey(shared, context);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(encrypted.nonce) as BufferSource, additionalData: enc.encode(context) as BufferSource },
    key,
    fromB64(encrypted.ciphertext) as BufferSource,
  );
  return JSON.parse(dec.decode(plain)) as Record<string, unknown>;
}

export function makePickupCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const raw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

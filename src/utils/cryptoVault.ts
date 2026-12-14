// Real Web Crypto API AES-256-GCM encryption + PBKDF2-SHA256 key derivation
// Compatible with both modern browsers and Node.js >= 20 (for unit tests)

const PBKDF2_ITERATIONS = 100_000;
const DEFAULT_DEVICE_PASSPHRASE = 'athar-local-vault-device-key-2026';

function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle;
  }
  throw new Error('Web Crypto API is unavailable in this environment.');
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateSaltBase64(): string {
  return bytesToBase64(getRandomBytes(16));
}

export async function sha256Hex(input: string): Promise<string> {
  const subtle = getSubtleCrypto();
  const encoded = new TextEncoder().encode(input);
  const digest = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function deriveAesKey(passphrase: string, saltBase64: string): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  const effectivePass = passphrase || DEFAULT_DEVICE_PASSPHRASE;
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(effectivePass),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  const saltBytes = base64ToBytes(saltBase64);
  const saltBuffer = new Uint8Array(saltBytes).buffer as ArrayBuffer;

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptPayload<T>(
  data: T,
  passphrase: string,
  saltBase64: string
): Promise<{ ivBase64: string; ciphertextBase64: string }> {
  const subtle = getSubtleCrypto();
  const key = await deriveAesKey(passphrase, saltBase64);
  const iv = getRandomBytes(12);
  const ivBuffer = new Uint8Array(iv).buffer as ArrayBuffer;
  const plaintext = new TextEncoder().encode(JSON.stringify(data));

  const encryptedBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: ivBuffer },
    key,
    plaintext
  );

  return {
    ivBase64: bytesToBase64(iv),
    ciphertextBase64: bytesToBase64(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptPayload<T>(
  ivBase64: string,
  ciphertextBase64: string,
  passphrase: string,
  saltBase64: string
): Promise<T> {
  const subtle = getSubtleCrypto();
  const key = await deriveAesKey(passphrase, saltBase64);
  const ivBytes = base64ToBytes(ivBase64);
  const ivBuffer = new Uint8Array(ivBytes).buffer as ArrayBuffer;
  const cipherBytes = base64ToBytes(ciphertextBase64);
  const cipherBuffer = new Uint8Array(cipherBytes).buffer as ArrayBuffer;

  const decryptedBuffer = await subtle.decrypt(
    { name: 'AES-GCM', iv: ivBuffer },
    key,
    cipherBuffer
  );

  const json = new TextDecoder().decode(decryptedBuffer);
  return JSON.parse(json) as T;
}

export function getDefaultPassphrase(): string {
  return DEFAULT_DEVICE_PASSPHRASE;
}

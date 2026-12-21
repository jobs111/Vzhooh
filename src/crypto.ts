// All cryptography goes through the browser's built-in WebCrypto: no home-made ciphers.
import { bs, concat, rnd, te, U8 } from './util';

const S = crypto.subtle;
const EMPTY = new Uint8Array(0);

export async function hkdf(ikm: U8, salt: U8 | null, info: string | U8, len: number): Promise<U8> {
  const k = await S.importKey('raw', bs(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await S.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: bs(salt || EMPTY), info: bs(typeof info === 'string' ? te.encode(info) : info) },
    k, len * 8);
  return new Uint8Array(bits);
}
export const aesKey = (raw: U8) => S.importKey('raw', bs(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);

/** AES-256-GCM with a random 96-bit nonce. Output: nonce | ciphertext+tag. */
export async function seal(key: CryptoKey, plain: U8, aad: U8): Promise<U8> {
  const iv = rnd(12);
  const ct = await S.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad) }, key, bs(plain));
  return concat(iv, new Uint8Array(ct));
}
export async function unseal(key: CryptoKey, data: U8, aad: U8): Promise<U8 | null> {
  if (data.length < 28) return null;
  try {
    const pt = await S.decrypt({ name: 'AES-GCM', iv: bs(data.subarray(0, 12)), additionalData: bs(aad) }, key, bs(data.subarray(12)));
    return new Uint8Array(pt);
  } catch { return null; }
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
export interface KeyPair { priv: CryptoKey; pub: U8 }
export async function ecdhGen(): Promise<KeyPair> {
  const kp = await S.generateKey(ECDH, false, ['deriveBits']);
  return { priv: kp.privateKey, pub: new Uint8Array(await S.exportKey('raw', kp.publicKey)) };
}
export async function ecdh(priv: CryptoKey, peerPub: U8): Promise<U8> {
  const pub = await S.importKey('raw', bs(peerPub), ECDH, false, []);
  return new Uint8Array(await S.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
}
export async function hmac(key: U8, data: U8): Promise<U8> {
  const k = await S.importKey('raw', bs(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await S.sign('HMAC', k, bs(data)));
}
export const sha256 = async (d: U8) => new Uint8Array(await S.digest('SHA-256', bs(d)));

const EMOJI = ('🐶 🐱 🦊 🐻 🐼 🐸 🐵 🦁 🐯 🐮 🐷 🐔 🐧 🦉 🦄 🐝 🦋 🐢 🐙 🐬 🐳 🦖 🌵 🌲 🌻 🍄 🍎 🍋 🍉 🍇 🍓 🍒 ' +
  '🥕 🌽 🍕 🍔 🍩 🍪 🎂 ☕ ⚽ 🏀 🎲 🎸 🎹 🎧 🎈 🎁 🚗 🚀 ✈️ ⛵ 🚲 🏠 ⛰️ 🌙 ⭐ ☀️ ⚡ 🔥 ❄️ 🌈 💎 🔑').split(' ');
/** Short authentication string: 4 emoji (24 bits) both sides compare to detect a man-in-the-middle. */
export function sasEmoji(b: U8): string {
  const n = (b[0] << 16) | (b[1] << 8) | b[2];
  return [18, 12, 6, 0].map(s => EMOJI[(n >> s) & 63]).join(' ');
}

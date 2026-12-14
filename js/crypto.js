// End-to-end encryption using the shared key.
// Everything (text, photos, videos, voice notes) is locked on the phone
// with AES-256-GCM before upload. The server only ever sees scrambled data.
// Uses the browser's built-in Web Crypto: no extra libraries.

const te = new TextEncoder();
const td = new TextDecoder();
const ITERATIONS = 250000;
export const KEY_CHECK_TEXT = 'howzapp-key-check-v1';

export function toB64(bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

export function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export function randomSalt() {
  return toB64(crypto.getRandomValues(new Uint8Array(16)));
}

// A strong, easy-to-type key, e.g. "maple-tiger-ocean-violet-42"
const WORDS = ('apple amber arrow bamboo basil beach berry blaze bloom breeze cactus canyon cedar cherry cloud ' +
  'cobalt comet coral cosmos daisy delta dune eagle ember falcon fern fig flame forest frost galaxy garden ginger ' +
  'glacier harbor hazel honey island ivory jade jasmine jungle kiwi lagoon lantern lemon lily lotus lunar mango ' +
  'maple meadow melon mint misty monsoon moon nectar nova oasis ocean olive orbit orchid otter palm panda papaya ' +
  'pearl pepper pine planet plum polar poppy prism quartz rain raven reef river robin rose ruby saffron sage ' +
  'sapphire shadow sky snow spark spice storm sugar summit sunny thunder tiger topaz tulip velvet violet ' +
  'willow winter zebra zephyr').split(' ');

export function generateKey() {
  const r = crypto.getRandomValues(new Uint32Array(5));
  const words = [0, 1, 2, 3].map((i) => WORDS[r[i] % WORDS.length]);
  return `${words.join('-')}-${10 + (r[4] % 90)}`;
}

async function pbkdf2(secret, salt, label) {
  const base = await crypto.subtle.importKey('raw', te.encode(secret), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(`${salt}|${label}`), iterations: ITERATIONS },
    base, 256);
}

// Fingerprint sent to the server to prove you know the key (it can't decrypt anything).
export async function deriveVerifier(secret, salt) {
  return toHex(await pbkdf2(secret.trim(), salt, 'auth'));
}

// The actual chat lock key. Never leaves the device.
export async function deriveChatKey(secret, salt) {
  const bits = await pbkdf2(secret.trim(), salt, 'chat');
  return crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptBytes(key, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function decryptBytes(key, data) {
  data = data instanceof Uint8Array ? data : new Uint8Array(data);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) }, key, data.subarray(12)));
}

export async function encryptJSON(key, obj) {
  return toB64(await encryptBytes(key, te.encode(JSON.stringify(obj))));
}

export async function decryptJSON(key, str) {
  return JSON.parse(td.decode(await decryptBytes(key, fromB64(str))));
}

export async function makeKeyCheck(key) {
  return encryptJSON(key, { c: KEY_CHECK_TEXT });
}

export async function testKeyCheck(key, keyCheck) {
  try {
    return (await decryptJSON(key, keyCheck)).c === KEY_CHECK_TEXT;
  } catch {
    return false;
  }
}

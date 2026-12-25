// node:crypto for a browser: random ids, and the two digests src/ uses to tell whether two things are the same. The browser's own digests
// answer later (crypto.subtle), and only on a page that came over https, so they are worked out here. Nothing in the demo is a secret.

export const randomBytes = (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n)));
/** crypto.randomUUID is not there on a page that came over plain http. */
export function randomUUID() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return b.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

const left = (x, n) => (x << n) | (x >>> (32 - n));
const right = (x, n) => (x >>> n) | (x << (32 - n));

const isPrime = (n) => {
  for (let i = 2; i * i <= n; i++) if (n % i === 0) return false;
  return true;
};
const PRIMES = Array.from({ length: 312 }, (_, i) => i).filter((n) => n > 1 && isPrime(n)).slice(0, 64);
const fraction = (x) => Math.floor((x - Math.floor(x)) * 2 ** 32) | 0; // the first 32 bits after the point: what SHA-256 takes its constants from
const K256 = PRIMES.map((p) => fraction(Math.cbrt(p)));

const ALGORITHMS = {
  sha1: {
    begin: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0],
    block(h, w) {
      for (let i = 16; i < 80; i++) w[i] = left(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      let [a, b, c, d, e] = h;
      for (let i = 0; i < 80; i++) {
        const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
        [a, b, c, d, e] = [(left(a, 5) + f + e + k + w[i]) | 0, a, left(b, 30), c, d];
      }
      return [a, b, c, d, e];
    },
  },
  sha256: {
    begin: PRIMES.slice(0, 8).map((p) => fraction(Math.sqrt(p))),
    block(h, w) {
      for (let i = 16; i < 64; i++) {
        const s0 = right(w[i - 15], 7) ^ right(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = right(w[i - 2], 17) ^ right(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, z] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (z + (right(e, 6) ^ right(e, 11) ^ right(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
        const t2 = ((right(a, 2) ^ right(a, 13) ^ right(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        [a, b, c, d, e, f, g, z] = [(t1 + t2) | 0, a, b, c, (d + t1) | 0, e, f, g];
      }
      return [a, b, c, d, e, f, g, z];
    },
  },
};

function digestOf({ begin, block }, bytes) {
  const size = Math.ceil((bytes.length + 9) / 64) * 64;
  const whole = new Uint8Array(size);
  whole.set(bytes);
  whole[bytes.length] = 0x80;
  const view = new DataView(whole.buffer);
  view.setUint32(size - 8, Math.floor(bytes.length / 2 ** 29));
  view.setUint32(size - 4, (bytes.length << 3) >>> 0);
  let h = begin;
  for (let at = 0; at < size; at += 64) h = block(h, Array.from({ length: 16 }, (_, i) => view.getInt32(at + i * 4))).map((x, i) => (x + h[i]) | 0);
  const out = new DataView(new ArrayBuffer(h.length * 4));
  h.forEach((x, i) => out.setInt32(i * 4, x));
  return Buffer.from(out.buffer);
}

export function createHash(name) {
  if (!Object.hasOwn(ALGORITHMS, name)) throw new Error(`the demo has no ${name}`);
  const parts = [];
  return {
    update(data) {
      parts.push(Buffer.from(data));
      return this;
    },
    digest(encoding) {
      const out = digestOf(ALGORITHMS[name], Buffer.concat(parts));
      return encoding ? out.toString(encoding) : out;
    },
  };
}
const timingSafeEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export default { randomBytes, randomUUID, createHash, timingSafeEqual };

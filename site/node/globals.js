// The few globals of Node that src/ uses, for a browser. Each is set only where there is none, so in Node itself nothing here changes anything.
// This module has to be the first one loaded: src/ uses some of them while it loads.

const encoder = new TextEncoder();
const fromBinary = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const toBinary = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
};

/** As much of Node's Buffer as src/ needs: bytes that can be made from text and read as text. */
export class Bytes extends Uint8Array {
  static from(value, encoding = "utf8") {
    if (typeof value !== "string") return new Bytes(value);
    if (encoding === "utf8" || encoding === "utf-8") return new Bytes(encoder.encode(value).buffer);
    if (encoding === "base64" || encoding === "base64url") return new Bytes(fromBinary(atob(value.replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/]/g, ""))).buffer);
    if (encoding === "hex") return new Bytes((value.match(/../g) ?? []).map((h) => Number.parseInt(h, 16)));
    if (encoding === "latin1") return new Bytes(fromBinary(value).buffer);
    throw new TypeError(`the demo's Buffer does not know ${encoding}`);
  }
  static alloc(size) {
    return new Bytes(size);
  }
  static isBuffer(value) {
    return value instanceof Bytes;
  }
  static byteLength(value) {
    return typeof value === "string" ? encoder.encode(value).length : value.byteLength;
  }
  static concat(list) {
    const out = new Bytes(list.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const b of list) {
      out.set(b, at);
      at += b.length;
    }
    return out;
  }
  equals(other) {
    return this.length === other.length && this.every((b, i) => b === other[i]);
  }
  toString(encoding = "utf8") {
    if (encoding === "utf8" || encoding === "utf-8") return new TextDecoder("utf-8", { ignoreBOM: true }).decode(this);
    if (encoding === "hex") return Array.from(this, (b) => b.toString(16).padStart(2, "0")).join("");
    if (encoding === "latin1") return toBinary(this);
    const base64 = btoa(toBinary(this));
    if (encoding === "base64") return base64;
    if (encoding === "base64url") return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    throw new TypeError(`the demo's Buffer does not know ${encoding}`);
  }
}

globalThis.Buffer ??= Bytes;
globalThis.process ??= { env: {}, platform: "linux", pid: 1, cwd: () => "/", kill() {} };
globalThis.setImmediate ??= (fn, ...args) => setTimeout(fn, 0, ...args);

// The UPI QR generator (assets/js/qr.js). Each symbol is read back by a small decoder written
// here from the QR spec, separately from the generator: format bits, unmasking, zigzag order,
// de-interleaving, Reed–Solomon check, byte-mode parse. (Also checked by hand with the macOS
// QR reader, CIDetector: 38/38 codes, versions 1–10, decoded.)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "assets/js/qr.js"), "utf8");
const ctx = {};
vm.createContext(ctx);
vm.runInContext(SRC, ctx);
const QR = ctx.NonHubQR;

// Level M: [total codewords, EC codewords per block, blocks] for versions 1–10.
const SPEC = [null, [26, 10, 1], [44, 16, 1], [70, 26, 1], [100, 18, 2], [134, 24, 2],
  [172, 16, 4], [196, 18, 4], [242, 22, 4], [292, 22, 5], [346, 26, 5]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function bch(data, gen, genBits) {
  let r = data << (genBits - 1);
  for (let i = 31; i >= genBits - 1; i--) if (r & (1 << i)) r ^= gen << (i - genBits + 1);
  return r;
}

function isFunction(v, n, x, y) {
  if ((x < 9 && y < 9) || (x >= n - 8 && y < 9) || (x < 9 && y >= n - 8)) return true; // finders, separators, format
  if (x === 6 || y === 6) return true;                                                  // timing
  if (v >= 7 && ((x >= n - 11 && x < n - 8 && y < 6) || (y >= n - 11 && y < n - 8 && x < 6))) return true;
  const a = ALIGN[v];
  for (const ax of a) for (const ay of a) {
    if ((ax === 6 && ay === 6) || (ax === 6 && ay === a[a.length - 1]) || (ax === a[a.length - 1] && ay === 6)) continue;
    if (Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2) return true;
  }
  return false;
}

const MASK = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];

function decode(q) {
  const n = q.size, v = (n - 17) / 4, m = (x, y) => (q.modules[y][x] ? 1 : 0);
  assert.ok(Number.isInteger(v) && v >= 1 && v <= 10, "size fits a version 1–10 symbol");

  // Fixed patterns: finder corners, timing line, dark module.
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    assert.equal(m(cx, cy), 1); assert.equal(m(cx - 3, cy), 1); assert.equal(m(cx - 2, cy), 0);
  }
  for (let i = 8; i < n - 8; i++) { assert.equal(m(i, 6), i % 2 === 0 ? 1 : 0); assert.equal(m(6, i), i % 2 === 0 ? 1 : 0); }
  assert.equal(m(8, n - 8), 1, "dark module");

  // Format information: both copies agree and are a valid BCH codeword.
  let f1 = 0, f2 = 0;
  const c1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  c1.forEach(([x, y], i) => { f1 |= m(x, y) << i; });
  for (let i = 0; i < 8; i++) f2 |= m(n - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) f2 |= m(8, n - 15 + i) << i;
  assert.equal(f1, f2, "format copies match");
  const fmt = f1 ^ 0x5412;
  assert.equal(bch(fmt >>> 10, 0x537, 11), fmt & 0x3FF, "format BCH");
  assert.equal(fmt >>> 13, 0, "error correction level M");
  const mask = (fmt >>> 10) & 7;

  if (v >= 7) {
    let vb = 0;
    for (let i = 0; i < 18; i++) vb |= m(n - 11 + (i % 3), Math.floor(i / 3)) << i;
    assert.equal(vb >>> 12, v, "version bits");
    assert.equal(bch(v, 0x1F25, 13), vb & 0xFFF, "version BCH");
  }

  // Zigzag read of data modules, unmasked.
  const bits = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = (((right + 1) & 2) === 0) ? n - 1 - i : i;
      if (!isFunction(v, n, x, y)) bits.push(m(x, y) ^ (MASK[mask](x, y) ? 1 : 0));
    }
  }
  const [total, ecLen, blocks] = SPEC[v];
  const words = [];
  for (let i = 0; i < total; i++) { let w = 0; for (let k = 0; k < 8; k++) w = (w << 1) | bits[i * 8 + k]; words.push(w); }

  // De-interleave and check every block's Reed–Solomon syndromes are zero.
  const shortLen = Math.floor(total / blocks), numShort = blocks - (total % blocks), dataShort = shortLen - ecLen;
  const bl = Array.from({ length: blocks }, (_, b) => ({ data: [], ec: [], dlen: dataShort + (b < numShort ? 0 : 1) }));
  let k = 0;
  for (let i = 0; i <= dataShort; i++) for (const b of bl) if (i < b.dlen) b.data.push(words[k++]);
  for (let i = 0; i < ecLen; i++) for (const b of bl) b.ec.push(words[k++]);
  assert.equal(k, total);
  for (const b of bl) {
    const poly = b.data.concat(b.ec);
    for (let r = 0; r < ecLen; r++) {
      let s = 0;
      for (const c of poly) s = mul(s, EXP[r]) ^ c;
      assert.equal(s, 0, "Reed–Solomon syndrome " + r);
    }
  }

  // Byte-mode payload.
  const data = [].concat(...bl.map((b) => b.data));
  const db = [];
  data.forEach((w) => { for (let i = 7; i >= 0; i--) db.push((w >>> i) & 1); });
  let p = 0;
  const read = (len) => { let x = 0; for (let i = 0; i < len; i++) x = (x << 1) | db[p++]; return x; };
  assert.equal(read(4), 4, "byte mode");
  const count = read(v < 10 ? 8 : 16), bytes = [];
  for (let i = 0; i < count; i++) bytes.push(read(8));
  return { version: v, mask, text: Buffer.from(bytes).toString("utf8") };
}

const UPI = "upi://pay?pa=nexusofnerds%40okaxis&pn=Nexus%20of%20Nerds&am=499.00&cu=INR&tn=NON%20HUB%20NH-ABC234";

test("a UPI payment link reads back exactly", () => {
  const r = decode(QR.matrix(UPI));
  assert.equal(r.text, UPI);
});

test("every version 1–10 and all lengths up to the limit read back", () => {
  const seen = new Set();
  for (const len of [1, 13, 14, 15, 27, 28, 40, 60, 80, 90, 120, 150, 180, 200, 212, 213]) {
    const text = Array.from({ length: len }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join("");
    const r = decode(QR.matrix(text));
    assert.equal(r.text, text);
    seen.add(r.version);
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("non-ASCII text is encoded as UTF-8", () => {
  const t = "₹499 · नमस्ते";
  assert.equal(decode(QR.matrix(t)).text, t);
});

test("text too long for version 10 throws instead of making a bad code", () => {
  assert.throws(() => QR.matrix("x".repeat(214)), /too long/);
});

test("many masks get used (the penalty picks among all eight)", () => {
  const masks = new Set();
  for (let i = 0; i < 40; i++) masks.add(decode(QR.matrix("NON HUB NH-" + i.toString(36).toUpperCase().padStart(6, "Q"))).mask);
  assert.ok(masks.size >= 3, "masks used: " + [...masks]);
});

test("qr.js follows the CSP rules (no innerHTML, inline styles or eval)", () => {
  assert.doesNotMatch(SRC, /innerHTML|insertAdjacentHTML|\.style\b|cssText|eval\(|new Function|setAttribute\(\s*["']style/);
});

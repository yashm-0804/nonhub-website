/*
 * NON HUB — tiny QR Code generator (ISO/IEC 18004), written for this site so no outside
 * script is needed. Byte mode, error correction level M (about 15% damage tolerance),
 * versions 1–10 (up to 213 bytes: plenty for a UPI payment link).
 *
 *   NonHubQR.matrix(text) → { size, modules[row][col] (true = dark) }
 *   NonHubQR.svg(text, { border: 4, label: "…" }) → an <svg> element (no inline styles)
 *
 * Checked by tests/qr.test.js, which reads every symbol back with its own small decoder.
 */
(function (root) {
  "use strict";

  // Error correction level M, versions 1–10: [EC codewords per block, [blocks, data codewords per block]...]
  var BLOCKS = [null,
    [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]],
    [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]];
  var ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  var EC_M = 0; // format bits for level M
  var MAX_VERSION = 10;

  function utf8(text) {
    var out = [], s = unescape(encodeURIComponent(String(text)));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  function dataCodewords(v) {
    var spec = BLOCKS[v], n = 0;
    for (var i = 1; i < spec.length; i++) n += spec[i][0] * spec[i][1];
    return n;
  }

  /* ---------- Reed–Solomon over GF(256), polynomial 0x11D ---------- */
  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rsDivisor(degree) {
    var result = [];
    for (var i = 0; i < degree - 1; i++) result.push(0);
    result.push(1);
    var r = 1;
    for (var k = 0; k < degree; k++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], r);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      r = gfMul(r, 0x02);
    }
    return result;
  }
  function rsRemainder(data, divisor) {
    var result = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coef, i) { result[i] ^= gfMul(coef, factor); });
    });
    return result;
  }

  /* ---------- data → codewords ---------- */
  function encodeData(bytes, v) {
    var bits = [];
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4);                              // byte mode
    put(bytes.length, v < 10 ? 8 : 16);     // character count
    bytes.forEach(function (b) { put(b, 8); });
    var capacity = dataCodewords(v) * 8;
    put(0, Math.min(4, capacity - bits.length));          // terminator
    while (bits.length % 8) bits.push(0);
    var words = [];
    for (var i = 0; i < bits.length; i += 8) {
      var w = 0;
      for (var j = 0; j < 8; j++) w = (w << 1) | bits[i + j];
      words.push(w);
    }
    for (var pad = 0xEC; words.length < capacity / 8; pad ^= 0xEC ^ 0x11) words.push(pad);
    return words;
  }

  function addEcAndInterleave(data, v) {
    var spec = BLOCKS[v], ecLen = spec[0], divisor = rsDivisor(ecLen);
    var blocks = [], k = 0;
    for (var g = 1; g < spec.length; g++) {
      for (var b = 0; b < spec[g][0]; b++) {
        var dat = data.slice(k, k + spec[g][1]);
        k += spec[g][1];
        blocks.push({ data: dat, ec: rsRemainder(dat, divisor) });
      }
    }
    var out = [], maxData = 0;
    blocks.forEach(function (bl) { maxData = Math.max(maxData, bl.data.length); });
    for (var i = 0; i < maxData; i++) blocks.forEach(function (bl) { if (i < bl.data.length) out.push(bl.data[i]); });
    for (var e = 0; e < ecLen; e++) blocks.forEach(function (bl) { out.push(bl.ec[e]); });
    return out;
  }

  /* ---------- the symbol ---------- */
  function Symbol(v) {
    this.v = v;
    this.size = 17 + 4 * v;
    this.mod = [];
    this.fn = [];
    for (var i = 0; i < this.size; i++) {
      this.mod.push(new Array(this.size).fill(false));
      this.fn.push(new Array(this.size).fill(false));
    }
  }
  Symbol.prototype.set = function (x, y, dark) { this.mod[y][x] = dark; this.fn[y][x] = true; };

  Symbol.prototype.drawFunctionPatterns = function () {
    var s = this, n = s.size, i;
    for (i = 0; i < n; i++) { s.set(6, i, i % 2 === 0); s.set(i, 6, i % 2 === 0); }   // timing
    [[3, 3], [n - 4, 3], [3, n - 4]].forEach(function (c) {                          // finders + separators
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var d = Math.max(Math.abs(dx), Math.abs(dy)), x = c[0] + dx, y = c[1] + dy;
          if (x >= 0 && x < n && y >= 0 && y < n) s.set(x, y, d !== 2 && d !== 4);
        }
      }
    });
    var pos = ALIGN[s.v];                                                              // alignment
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < pos.length; b++) {
        if ((a === 0 && b === 0) || (a === 0 && b === pos.length - 1) || (a === pos.length - 1 && b === 0)) continue;
        for (var dy2 = -2; dy2 <= 2; dy2++) {
          for (var dx2 = -2; dx2 <= 2; dx2++) {
            s.set(pos[a] + dx2, pos[b] + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1);
          }
        }
      }
    }
    s.drawFormat(0);   // reserve the format areas (real bits drawn after masking)
    if (s.v >= 7) s.drawVersion();
  };

  Symbol.prototype.drawFormat = function (mask) {
    var s = this, n = s.size;
    var data = (EC_M << 3) | mask, rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    var bits = ((data << 10) | rem) ^ 0x5412;
    function bit(k) { return ((bits >>> k) & 1) !== 0; }
    for (i = 0; i <= 5; i++) s.set(8, i, bit(i));
    s.set(8, 7, bit(6));
    s.set(8, 8, bit(7));
    s.set(7, 8, bit(8));
    for (i = 9; i < 15; i++) s.set(14 - i, 8, bit(i));
    for (i = 0; i < 8; i++) s.set(n - 1 - i, 8, bit(i));
    for (i = 8; i < 15; i++) s.set(8, n - 15 + i, bit(i));
    s.set(8, n - 8, true);   // the dark module
  };

  Symbol.prototype.drawVersion = function () {
    var rem = this.v;
    for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    var bits = (this.v << 12) | rem;
    for (i = 0; i < 18; i++) {
      var dark = ((bits >>> i) & 1) !== 0, a = this.size - 11 + (i % 3), b = Math.floor(i / 3);
      this.set(a, b, dark);
      this.set(b, a, dark);
    }
  };

  Symbol.prototype.drawCodewords = function (words) {
    var n = this.size, i = 0, total = words.length * 8;
    for (var right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < n; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? n - 1 - vert : vert;
          if (!this.fn[y][x] && i < total) {
            this.mod[y][x] = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }
  };

  var MASKS = [
    function (x, y) { return (x + y) % 2 === 0; },
    function (x, y) { return y % 2 === 0; },
    function (x) { return x % 3 === 0; },
    function (x, y) { return (x + y) % 3 === 0; },
    function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
    function (x, y) { return (x * y) % 2 + (x * y) % 3 === 0; },
    function (x, y) { return ((x * y) % 2 + (x * y) % 3) % 2 === 0; },
    function (x, y) { return ((x + y) % 2 + (x * y) % 3) % 2 === 0; }
  ];
  Symbol.prototype.applyMask = function (m) {
    for (var y = 0; y < this.size; y++) {
      for (var x = 0; x < this.size; x++) {
        if (!this.fn[y][x] && MASKS[m](x, y)) this.mod[y][x] = !this.mod[y][x];
      }
    }
  };

  // Standard penalty score: long runs, 2×2 blocks, finder-like patterns, dark/light balance.
  Symbol.prototype.penalty = function () {
    var n = this.size, m = this.mod, score = 0, dark = 0, x, y;
    function lines(get) {
      for (var a = 0; a < n; a++) {
        var run = 1;
        for (var b = 1; b <= n; b++) {
          if (b < n && get(a, b) === get(a, b - 1)) run++;
          else { if (run >= 5) score += 3 + (run - 5); run = 1; }
        }
        for (var c = 0; c + 11 <= n; c++) {
          var p = [];
          for (var k = 0; k < 11; k++) p.push(get(a, c + k) ? 1 : 0);
          var s = p.join("");
          if (s === "10111010000" || s === "00001011101") score += 40;
        }
      }
    }
    lines(function (r, c) { return m[r][c]; });
    lines(function (c, r) { return m[r][c]; });
    for (y = 0; y < n - 1; y++) {
      for (x = 0; x < n - 1; x++) {
        var col = m[y][x];
        if (col === m[y][x + 1] && col === m[y + 1][x] && col === m[y + 1][x + 1]) score += 3;
      }
    }
    for (y = 0; y < n; y++) for (x = 0; x < n; x++) if (m[y][x]) dark++;
    score += 10 * Math.floor(Math.abs(dark * 100 / (n * n) - 50) / 5);
    return score;
  };

  function matrix(text) {
    var bytes = utf8(text), v;
    for (v = 1; v <= MAX_VERSION; v++) {
      if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(v) * 8) break;
    }
    if (v > MAX_VERSION) throw new Error("QR text too long");
    var words = addEcAndInterleave(encodeData(bytes, v), v);
    var best = null, bestScore = Infinity;
    for (var m = 0; m < 8; m++) {
      var s = new Symbol(v);
      s.drawFunctionPatterns();
      s.drawCodewords(words);
      s.applyMask(m);
      s.drawFormat(m);
      var score = s.penalty();
      if (score < bestScore) { bestScore = score; best = s; }
    }
    return { size: best.size, version: v, modules: best.mod };
  }

  // One <path> of 1×1 squares on a white quiet zone; scales crisply at any size.
  function svg(text, opts) {
    opts = opts || {};
    var q = matrix(text), border = opts.border == null ? 4 : opts.border, full = q.size + border * 2;
    var NS = "http://www.w3.org/2000/svg", d = [];
    for (var y = 0; y < q.size; y++) {
      for (var x = 0; x < q.size; x++) if (q.modules[y][x]) d.push("M" + (x + border) + " " + (y + border) + "h1v1h-1z");
    }
    var el = document.createElementNS(NS, "svg");
    el.setAttribute("viewBox", "0 0 " + full + " " + full);
    el.setAttribute("shape-rendering", "crispEdges");
    el.setAttribute("role", "img");
    if (opts.label) el.setAttribute("aria-label", opts.label);
    var bg = document.createElementNS(NS, "rect");
    bg.setAttribute("width", full); bg.setAttribute("height", full); bg.setAttribute("fill", "#FFFFFF");
    var p = document.createElementNS(NS, "path");
    p.setAttribute("d", d.join("")); p.setAttribute("fill", "#000000");
    el.appendChild(bg); el.appendChild(p);
    return el;
  }

  root.NonHubQR = { matrix: matrix, svg: svg };
})(typeof window !== "undefined" ? window : this);

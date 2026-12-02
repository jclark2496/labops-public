"use strict";
// Deterministic PRNG: sha256(seed labels) -> xoshiro128**. Same labels, same stream.
const { createHash } = require("node:crypto");

function seedWords(...labels) {
  const h = createHash("sha256").update(JSON.stringify(labels)).digest();
  return [0, 4, 8, 12].map(i => h.readUInt32LE(i) || 0x9e3779b9);
}
function rotl(x, k) { return ((x << k) | (x >>> (32 - k))) >>> 0; }

function createRng(...labels) {
  let [a, b, c, d] = seedWords(...labels);
  function nextU32() {
    const result = (rotl((b * 5) >>> 0, 7) * 9) >>> 0;
    const t = (b << 9) >>> 0;
    c ^= a; d ^= b; b ^= c; a ^= d; c ^= t; d = rotl(d, 11);
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    return result;
  }
  const rng = {
    labels,
    u32: nextU32,
    float: () => nextU32() / 4294967296,
    int: (min, max) => min + Math.floor((nextU32() / 4294967296) * (max - min + 1)),
    pick: arr => arr[Math.floor((nextU32() / 4294967296) * arr.length)],
    chance: p => nextU32() / 4294967296 < p,
    // Approximate normal via sum of uniforms, clamped to +-3 sigma.
    normal: (mean, sd) => {
      let s = 0; for (let i = 0; i < 6; i++) s += nextU32() / 4294967296;
      return mean + Math.max(-3, Math.min(3, (s - 3) * Math.SQRT2)) * sd;
    },
    weighted: entries => {
      const total = entries.reduce((n, [, w]) => n + w, 0);
      let r = (nextU32() / 4294967296) * total;
      for (const [v, w] of entries) { if ((r -= w) < 0) return v; }
      return entries[entries.length - 1][0];
    },
    fork: (...more) => createRng(...labels, ...more),
  };
  return rng;
}
module.exports = { createRng };

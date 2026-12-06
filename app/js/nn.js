// Our own small AI: a tiny convolutional network that knows the 27 letter shapes.
// Pure JavaScript (no libraries), so it runs offline on the phone and trains in a browser on the PC.
//
// input 1x32x32 -> conv3x3(8) relu pool -> conv3x3(16) relu pool -> conv3x3(32) relu pool
//              -> dense 512->64 relu -> dense 64->27 -> softmax

export const ARCH = [
  { type: 'conv', in: 1, out: 8, size: 32 },
  { type: 'conv', in: 8, out: 16, size: 16 },
  { type: 'conv', in: 16, out: 32, size: 8 },
  { type: 'dense', in: 512, out: 64, relu: true },
  { type: 'dense', in: 64, out: 27, relu: false },
];

function randn() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

export function createModel() {
  const layers = ARCH.map((a) => {
    const fanIn = a.type === 'conv' ? a.in * 9 : a.in;
    const nW = a.type === 'conv' ? a.out * a.in * 9 : a.out * a.in;
    const W = new Float32Array(nW).map(() => randn() * Math.sqrt(2 / fanIn));
    return { ...a, W, b: new Float32Array(a.out) };
  });
  return { layers, meta: { created: new Date().toISOString() } };
}

// ---- the heavy loops ----
// Every picture inside the network is kept with a border of one empty pixel around it ("padded"), so the 3×3 window
// never has to test for the edge, and the nine multiplications of a window are written out in one line.
// The work buffers are made once and used again for every letter (no new memory per letter).

/** 3×3 convolution + ReLU. xp: padded input, C × (S+2) × (S+2). y: output, O × S × S. */
function convFwd(L, xp, S, y) {
  const { in: C, out: O, W, b } = L, P = S + 2, SS = S * S, PP = P * P;
  for (let o = 0; o < O; o++) {
    const yo = o * SS, bo = b[o];
    for (let i = 0; i < SS; i++) y[yo + i] = bo;
    for (let c = 0; c < C; c++) {
      const wb = (o * C + c) * 9, base = c * PP;
      const w0 = W[wb], w1 = W[wb + 1], w2 = W[wb + 2], w3 = W[wb + 3], w4 = W[wb + 4], w5 = W[wb + 5], w6 = W[wb + 6], w7 = W[wb + 7], w8 = W[wb + 8];
      for (let yy = 0; yy < S; yy++) {
        const r0 = base + yy * P, r1 = r0 + P, r2 = r1 + P, yr = yo + yy * S;
        for (let xx = 0; xx < S; xx++) {
          y[yr + xx] += w0 * xp[r0 + xx] + w1 * xp[r0 + xx + 1] + w2 * xp[r0 + xx + 2]
            + w3 * xp[r1 + xx] + w4 * xp[r1 + xx + 1] + w5 * xp[r1 + xx + 2]
            + w6 * xp[r2 + xx] + w7 * xp[r2 + xx + 1] + w8 * xp[r2 + xx + 2];
        }
      }
    }
  }
  const n = O * SS;
  for (let i = 0; i < n; i++) if (y[i] < 0) y[i] = 0;
}

/**
 * Backward step of convFwd. dy: gradient at the output (O × S × S); it is first set to 0 where the output was 0 (ReLU).
 * Adds the weight gradients to g; dxp (padded, C × (S+2) × (S+2), or null) gets the gradient at the input.
 */
function convBwd(L, xp, y, dy, S, g, dxp) {
  const { in: C, out: O, W } = L, P = S + 2, SS = S * S, PP = P * P;
  const n = O * SS;
  for (let i = 0; i < n; i++) if (y[i] <= 0) dy[i] = 0;
  if (dxp) dxp.fill(0);
  const gW = g.W, gb = g.b;
  for (let o = 0; o < O; o++) {
    const yo = o * SS;
    let sb = 0; for (let i = 0; i < SS; i++) sb += dy[yo + i];
    gb[o] += sb;
    if (sb === 0) { let any = false; for (let i = 0; i < SS; i++) if (dy[yo + i] !== 0) { any = true; break; } if (!any) continue; }
    for (let c = 0; c < C; c++) {
      const wb = (o * C + c) * 9, base = c * PP;
      const w0 = W[wb], w1 = W[wb + 1], w2 = W[wb + 2], w3 = W[wb + 3], w4 = W[wb + 4], w5 = W[wb + 5], w6 = W[wb + 6], w7 = W[wb + 7], w8 = W[wb + 8];
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0, s6 = 0, s7 = 0, s8 = 0;
      for (let yy = 0; yy < S; yy++) {
        const r0 = base + yy * P, r1 = r0 + P, r2 = r1 + P, yr = yo + yy * S;
        for (let xx = 0; xx < S; xx++) {
          const d = dy[yr + xx];
          if (d === 0) continue; // (about half of the outputs are 0 after the ReLU)
          const a = r0 + xx, m = r1 + xx, z = r2 + xx;
          s0 += d * xp[a]; s1 += d * xp[a + 1]; s2 += d * xp[a + 2];
          s3 += d * xp[m]; s4 += d * xp[m + 1]; s5 += d * xp[m + 2];
          s6 += d * xp[z]; s7 += d * xp[z + 1]; s8 += d * xp[z + 2];
          if (dxp) {
            dxp[a] += d * w0; dxp[a + 1] += d * w1; dxp[a + 2] += d * w2;
            dxp[m] += d * w3; dxp[m + 1] += d * w4; dxp[m + 2] += d * w5;
            dxp[z] += d * w6; dxp[z + 1] += d * w7; dxp[z + 2] += d * w8;
          }
        }
      }
      gW[wb] += s0; gW[wb + 1] += s1; gW[wb + 2] += s2; gW[wb + 3] += s3; gW[wb + 4] += s4; gW[wb + 5] += s5; gW[wb + 6] += s6; gW[wb + 7] += s7; gW[wb + 8] += s8;
    }
  }
}

/** 2×2 max pooling of x (C × S × S) into out; pad = 1 writes out with the empty border. arg: where each maximum was. */
function poolFwd(x, C, S, out, arg, pad) {
  const H = S >> 1, P = H + 2 * pad, SS = S * S;
  for (let c = 0; c < C; c++) for (let yy = 0; yy < H; yy++) {
    const r = c * SS + 2 * yy * S, ro = c * P * P + (yy + pad) * P + pad, ra = c * H * H + yy * H;
    for (let xx = 0; xx < H; xx++) {
      const i = r + 2 * xx;
      let best = x[i], bi = i;
      if (x[i + 1] > best) { best = x[i + 1]; bi = i + 1; }
      if (x[i + S] > best) { best = x[i + S]; bi = i + S; }
      if (x[i + S + 1] > best) { best = x[i + S + 1]; bi = i + S + 1; }
      out[ro + xx] = best; arg[ra + xx] = bi;
    }
  }
}
/** Backward of poolFwd: the gradient of each pooled value goes to the place its maximum came from. */
function poolBwd(dout, arg, C, H, pad, dx) {
  dx.fill(0);
  const P = H + 2 * pad;
  for (let c = 0; c < C; c++) for (let yy = 0; yy < H; yy++) {
    const ro = c * P * P + (yy + pad) * P + pad, ra = c * H * H + yy * H;
    for (let xx = 0; xx < H; xx++) dx[arg[ra + xx]] += dout[ro + xx];
  }
}

const bufs = () => ({
  x0: new Float32Array(34 * 34),
  a1: new Float32Array(8 * 1024), p1: new Float32Array(8 * 18 * 18), g1: new Int32Array(8 * 256),
  a2: new Float32Array(16 * 256), p2: new Float32Array(16 * 10 * 10), g2: new Int32Array(16 * 64),
  a3: new Float32Array(32 * 64), p3: new Float32Array(512), g3: new Int32Array(512),
  h: new Float32Array(64), p: new Float32Array(27),
  da1: new Float32Array(8 * 1024), dp1: new Float32Array(8 * 18 * 18), da2: new Float32Array(16 * 256), dp2: new Float32Array(16 * 10 * 10),
  da3: new Float32Array(32 * 64), dp3: new Float32Array(512), dh: new Float32Array(64), dz: new Float32Array(27),
});
let B = null;

/** Run the network on one letter (Float32Array 1024, 1 = ink). The result stays in the work buffers B. */
function forward(model, x) {
  if (!B) B = bufs();
  const [c1, c2, c3, d1, d2] = model.layers;
  const { x0, a1, p1, g1, a2, p2, g2, a3, p3, g3, h, p } = B;
  for (let y = 0; y < 32; y++) { const o = (y + 1) * 34 + 1, r = y * 32; for (let xx = 0; xx < 32; xx++) x0[o + xx] = x[r + xx]; }
  convFwd(c1, x0, 32, a1); poolFwd(a1, 8, 32, p1, g1, 1);
  convFwd(c2, p1, 16, a2); poolFwd(a2, 16, 16, p2, g2, 1);
  convFwd(c3, p2, 8, a3); poolFwd(a3, 32, 8, p3, g3, 0);
  { const W = d1.W, b = d1.b; for (let o = 0; o < 64; o++) { let s = b[o]; const r = o * 512; for (let i = 0; i < 512; i++) s += W[r + i] * p3[i]; h[o] = s < 0 ? 0 : s; } }
  let m = -Infinity;
  { const W = d2.W, b = d2.b; for (let o = 0; o < 27; o++) { let s = b[o]; const r = o * 64; for (let i = 0; i < 64; i++) s += W[r + i] * h[i]; p[o] = s; if (s > m) m = s; } }
  let sum = 0; for (let o = 0; o < 27; o++) { p[o] = Math.exp(p[o] - m); sum += p[o]; }
  for (let o = 0; o < 27; o++) p[o] /= sum;
  return p;
}

/** Probabilities for one 32x32 letter (Float32Array 1024, 1 = ink). */
export const predict = (model, x) => Float32Array.from(forward(model, x));

function zeroGrads(model) { return model.layers.map((L) => ({ W: new Float32Array(L.W.length), b: new Float32Array(L.b.length) })); }

/** Backward pass for the letter that was just run forward: adds its gradients to grads. */
function backward(model, label, grads) {
  const [c1, c2, c3, d1, d2] = model.layers;
  const { x0, a1, p1, g1, a2, p2, g2, a3, p3, g3, h, p, da1, dp1, da2, dp2, da3, dp3, dh, dz } = B;
  dz.set(p); dz[label] -= 1;
  // dense 2
  dh.fill(0);
  { const gW = grads[4].W, gb = grads[4].b, W = d2.W; for (let o = 0; o < 27; o++) { const d = dz[o]; gb[o] += d; const r = o * 64; for (let i = 0; i < 64; i++) { gW[r + i] += d * h[i]; dh[i] += d * W[r + i]; } } }
  for (let i = 0; i < 64; i++) if (h[i] <= 0) dh[i] = 0;
  // dense 1
  dp3.fill(0);
  { const gW = grads[3].W, gb = grads[3].b, W = d1.W; for (let o = 0; o < 64; o++) { const d = dh[o]; if (!d) continue; gb[o] += d; const r = o * 512; for (let i = 0; i < 512; i++) { gW[r + i] += d * p3[i]; dp3[i] += d * W[r + i]; } } }
  poolBwd(dp3, g3, 32, 4, 0, da3);
  convBwd(c3, p2, a3, da3, 8, grads[2], dp2);
  poolBwd(dp2, g2, 16, 8, 1, da2);
  convBwd(c2, p1, a2, da2, 16, grads[1], dp1);
  poolBwd(dp1, g1, 8, 16, 1, da1);
  convBwd(c1, x0, a1, da1, 32, grads[0], null);
}

/** For testing: loss and gradients for one letter. */
export function gradients(model, x, label) {
  const g = zeroGrads(model);
  const p = forward(model, x);
  const loss = -Math.log(p[label] + 1e-9);
  backward(model, label, g);
  return { loss, grads: g };
}

/** Adam optimizer state. */
export function createTrainer(model, lr = 0.002) {
  const m = zeroGrads(model), v = zeroGrads(model);
  return { model, m, v, t: 0, lr };
}

/** One minibatch step. xs: array of Float32Array(1024), ys: array of class indices. Returns mean loss. */
export function trainBatch(tr, xs, ys) {
  if (!tr.g) tr.g = zeroGrads(tr.model);
  const grads = tr.g;
  for (const g of grads) { g.W.fill(0); g.b.fill(0); }
  let loss = 0;
  for (let k = 0; k < xs.length; k++) {
    const p = forward(tr.model, xs[k]);
    loss -= Math.log(p[ys[k]] + 1e-9);
    backward(tr.model, ys[k], grads);
  }
  tr.t++;
  const b1 = 0.9, b2 = 0.999, eps = 1e-8, n = xs.length;
  const c1 = 1 - b1 ** tr.t, c2 = 1 - b2 ** tr.t;
  tr.model.layers.forEach((L, li) => {
    for (const key of ['W', 'b']) {
      const P = L[key], G = grads[li][key], M = tr.m[li][key], V = tr.v[li][key];
      const decay = key === 'W' ? 1e-4 : 0;
      for (let i = 0; i < P.length; i++) {
        const gr = G[i] / n + decay * P[i];
        M[i] = b1 * M[i] + (1 - b1) * gr;
        V[i] = b2 * V[i] + (1 - b2) * gr * gr;
        P[i] -= (tr.lr * (M[i] / c1)) / (Math.sqrt(V[i] / c2) + eps);
      }
    }
  });
  return loss / n;
}

// ---- saving / loading the model as a small JSON file ----
const b64 = (f32) => { const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new Float32Array(u8.buffer); };

export function serializeModel(model) {
  return JSON.stringify({
    format: 'ktav-ashuri-cnn', version: 1, letters: 'אבגדהוזחטיכךלמםנןסעפףצץקרשת', meta: model.meta,
    layers: model.layers.map((L) => ({ type: L.type, in: L.in, out: L.out, size: L.size, relu: L.relu, W: b64(L.W), b: b64(L.b) })),
  });
}

export function deserializeModel(json) {
  const o = typeof json === 'string' ? JSON.parse(json) : json;
  if (o.format !== 'ktav-ashuri-cnn') throw new Error('This is not a letter model file');
  return { meta: o.meta || {}, layers: o.layers.map((L) => ({ ...L, W: unb64(L.W), b: unb64(L.b) })) };
}

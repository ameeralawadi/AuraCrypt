// Runs AuraCrypt's intent model in plain JavaScript: a SentencePiece-unigram tokenizer and a 12-layer
// MiniLM encoder with int8 weights (one scale per row), mean pooling and a linear intent head.
// Pure computation: no file, network or process access. Inputs are length-limited by the caller.

function readModel(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(0, true);
  if (headerLength > 1 << 22 || 4 + headerLength > bytes.byteLength) throw new Error("The assistant model file is damaged.");
  const header = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + 4, headerLength).toString("utf8"));
  const base = 4 + headerLength;
  const tensors = {};
  if (!(header.hidden > 0 && header.heads > 0 && header.hidden % header.heads === 0 && header.layers > 0 && header.eps > 0) || !header.tensors)
    throw new Error("The assistant model file is damaged.");
  for (const [name, { dtype, shape, offset }] of Object.entries(header.tensors)) {
    if ((dtype !== "int8" && dtype !== "float32") || !Array.isArray(shape) || !shape.every(n => Number.isSafeInteger(n) && n > 0))
      throw new Error("The assistant model file is damaged.");
    const count = shape.reduce((a, b) => a * b, 1);
    const size = count * (dtype === "int8" ? 1 : 4);
    if (!Number.isSafeInteger(offset) || offset < 0 || base + offset + size > bytes.byteLength) throw new Error("The assistant model file is damaged.");
    // float32 tensors are copied into aligned buffers; int8 views share the loaded bytes (no alignment needed).
    const slice = bytes.slice(base + offset, base + offset + size);
    tensors[name] = { shape, data: dtype === "int8" ? new Int8Array(slice.buffer, slice.byteOffset, count) : new Float32Array(slice.buffer.slice(slice.byteOffset, slice.byteOffset + size)) };
  }
  return { header, tensors };
}

function createTokenizer({ vocab, unk, bos, eos }) {
  const pieces = new Map();
  let maxLength = 0, minScore = Infinity;
  vocab.forEach(([piece, score], id) => {
    if (!pieces.has(piece)) pieces.set(piece, [id, score]);
    maxLength = Math.max(maxLength, piece.length); minScore = Math.min(minScore, score);
  });
  const unkScore = minScore - 10;
  // Viterbi over one ▁-prefixed word: the highest-scoring split into known pieces.
  function word(text) {
    const n = text.length, best = new Float64Array(n + 1).fill(-Infinity), from = new Int32Array(n + 1), piece = new Int32Array(n + 1);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      if (best[i] === -Infinity) continue;
      let matched = false;
      for (let j = i + 1; j <= Math.min(n, i + maxLength); j++) {
        const hit = pieces.get(text.slice(i, j));
        if (!hit) continue;
        if (j === i + 1) matched = true;
        if (best[i] + hit[1] > best[j]) { best[j] = best[i] + hit[1]; from[j] = i; piece[j] = hit[0]; }
      }
      if (!matched) {
        const step = text.codePointAt(i) > 0xffff ? 2 : 1; // an unknown character becomes <unk>
        if (best[i] + unkScore > best[i + step]) { best[i + step] = best[i] + unkScore; from[i + step] = i; piece[i + step] = unk; }
      }
    }
    const ids = [];
    for (let j = n; j > 0; j = from[j]) ids.push(piece[j]);
    ids.reverse();
    return ids.filter((id, k) => id !== unk || ids[k - 1] !== unk); // consecutive unknowns merge into one
  }
  return function encode(text, maxTokens) {
    const normalized = text.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    const ids = [bos];
    for (const part of normalized.split(" ")) if (part) ids.push(...word("▁" + part));
    ids.push(eos);
    return ids.length > maxTokens ? [...ids.slice(0, maxTokens - 1), eos] : ids;
  };
}

// erf with |error| < 1.5e-7 (Abramowitz & Stegun 7.1.26), for exact GELU.
function erf(x) {
  const sign = x < 0 ? -1 : 1; x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return sign * (1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}

function createModel(modelBytes, tokenizerSpec, manifest) {
  const { header, tensors } = readModel(modelBytes);
  const t = (name) => { const value = tensors[name]; if (!value) throw new Error("The assistant model file is incomplete."); return value; };
  const H = header.hidden, heads = header.heads, dh = H / heads, eps = header.eps;
  const encode = createTokenizer(tokenizerSpec);
  const labels = manifest.labels;
  if (t("head.weight").shape[0] !== labels.length) throw new Error("The assistant model does not match its labels.");

  // y[T][out] = x[T][in] · (q * scale)ᵀ + bias
  function linear(x, T, name) {
    const q = t(`${name}.q`), scale = t(`${name}.scale`).data, bias = t(`${name}.bias`).data;
    const [out, inner] = q.shape, w = q.data, y = new Float32Array(T * out);
    for (let o = 0; o < out; o++) {
      const row = o * inner, s = scale[o], b = bias[o];
      for (let r = 0; r < T; r++) {
        const xr = r * inner; let sum = 0;
        for (let i = 0; i < inner; i++) sum += x[xr + i] * w[row + i];
        y[r * out + o] = sum * s + b;
      }
    }
    return y;
  }
  function layerNorm(x, T, name) {
    const g = t(`${name}.weight`).data, b = t(`${name}.bias`).data;
    for (let r = 0; r < T; r++) {
      const o = r * H; let mean = 0, variance = 0;
      for (let i = 0; i < H; i++) mean += x[o + i];
      mean /= H;
      for (let i = 0; i < H; i++) { const d = x[o + i] - mean; variance += d * d; }
      const inv = 1 / Math.sqrt(variance / H + eps);
      for (let i = 0; i < H; i++) x[o + i] = (x[o + i] - mean) * inv * g[i] + b[i];
    }
    return x;
  }
  function logits(text) {
    const ids = encode(text, manifest.maxTokens), T = ids.length;
    const word = t("embeddings.word.q"), wordScale = t("embeddings.word.scale").data, position = t("embeddings.position").data, type = t("embeddings.token_type").data;
    let x = new Float32Array(T * H);
    ids.forEach((id, r) => {
      const s = wordScale[id];
      for (let i = 0; i < H; i++) x[r * H + i] = word.data[id * H + i] * s + position[r * H + i] + type[i];
    });
    layerNorm(x, T, "embeddings.ln");
    const scores = new Float32Array(T), norm = 1 / Math.sqrt(dh);
    for (let layer = 0; layer < header.layers; layer++) {
      const p = `layer${layer}`;
      const Q = linear(x, T, `${p}.q`), K = linear(x, T, `${p}.k`), V = linear(x, T, `${p}.v`), context = new Float32Array(T * H);
      for (let h = 0; h < heads; h++) {
        const off = h * dh;
        for (let a = 0; a < T; a++) {
          let max = -Infinity;
          for (let b = 0; b < T; b++) {
            let sum = 0;
            for (let d = 0; d < dh; d++) sum += Q[a * H + off + d] * K[b * H + off + d];
            scores[b] = sum * norm; if (scores[b] > max) max = scores[b];
          }
          let total = 0;
          for (let b = 0; b < T; b++) { scores[b] = Math.exp(scores[b] - max); total += scores[b]; }
          for (let b = 0; b < T; b++) {
            const weight = scores[b] / total;
            for (let d = 0; d < dh; d++) context[a * H + off + d] += weight * V[b * H + off + d];
          }
        }
      }
      const attended = linear(context, T, `${p}.o`);
      for (let i = 0; i < attended.length; i++) attended[i] += x[i];
      layerNorm(attended, T, `${p}.ln1`);
      const inner = linear(attended, T, `${p}.ffn1`);
      for (let i = 0; i < inner.length; i++) inner[i] = 0.5 * inner[i] * (1 + erf(inner[i] / Math.SQRT2));
      const output = linear(inner, T, `${p}.ffn2`);
      for (let i = 0; i < output.length; i++) output[i] += attended[i];
      x = layerNorm(output, T, `${p}.ln2`);
    }
    const pooled = new Float32Array(H);
    for (let r = 0; r < T; r++) for (let i = 0; i < H; i++) pooled[i] += x[r * H + i] / T;
    const w = t("head.weight").data, b = t("head.bias").data, result = new Float32Array(labels.length);
    for (let o = 0; o < labels.length; o++) {
      let sum = b[o];
      for (let i = 0; i < H; i++) sum += pooled[i] * w[o * H + i];
      result[o] = sum;
    }
    return result;
  }
  function classify(text) {
    const raw = logits(text), z = Array.from(raw, v => v / manifest.temperature), max = Math.max(...z);
    const exp = z.map(v => Math.exp(v - max)), total = exp.reduce((a, b) => a + b, 0);
    return labels.map((label, i) => ({ label, p: exp[i] / total })).sort((a, b) => b.p - a.p);
  }
  return { encode: (text) => encode(text, manifest.maxTokens), logits, classify, labels };
}

module.exports = { createModel, createTokenizer, readModel };

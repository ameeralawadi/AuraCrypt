"""Shrinks the trained model and writes it for the app's JavaScript runtime (../assistant-model/).
1. Prunes the 250k-piece multilingual vocabulary to Latin, Arabic, digits and punctuation (+ every piece the data uses).
2. Quantizes every weight matrix to int8 with one scale per row (embeddings included).
3. Evaluates the quantized weights, calibrates confidence, and writes reference logits for the JavaScript parity test."""
import hashlib, json, struct
from pathlib import Path
import numpy as np
import torch
from tokenizers import Tokenizer
from transformers import AutoConfig, AutoModel
from train import IntentModel, MAX_LEN, OUT, HERE

APP = HERE.parent / "assistant-model"
WORK = OUT / "export"

def allowed(piece):
    for ch in piece.replace("▁", ""):
        code = ord(ch)
        if ch.isascii() and ch.isprintable(): continue
        if 0x0600 <= code <= 0x06FF or 0x0750 <= code <= 0x077F or 0xFB50 <= code <= 0xFDFF or 0xFE70 <= code <= 0xFEFF: continue
        if ch in "‌‍‎‏«»“”‘’–—…•": continue
        return False
    return True

def rows(name, folder=OUT):
    return [json.loads(l) for l in (folder / name).read_text(encoding="utf-8").splitlines()]

def quantize(matrix):
    """int8, one symmetric scale per row: row ≈ q * scale."""
    m = matrix.detach().float().numpy()
    scale = np.maximum(np.abs(m).max(1), 1e-12) / 127.0
    q = np.clip(np.round(m / scale[:, None]), -127, 127).astype(np.int8)
    return q, scale.astype(np.float32)

def main():
    model_dir = OUT / "model"
    WORK.mkdir(parents=True, exist_ok=True); APP.mkdir(exist_ok=True)
    labels = json.loads((model_dir / "labels.json").read_text(encoding="utf-8"))
    config = AutoConfig.from_pretrained(model_dir)
    model = IntentModel(AutoModel.from_config(config, attn_implementation="eager"), len(labels))
    model.load_state_dict(torch.load(model_dir / "intent.pt", map_location="cpu", weights_only=True))
    model.eval()
    assert config.model_type == "bert" and config.hidden_act == "gelu" and config.position_embedding_type == "absolute"

    # --- vocabulary pruning ---
    spec = json.loads((model_dir / "tokenizer.json").read_text(encoding="utf-8"))
    vocab = spec["model"]["vocab"]
    full = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
    val, test = rows("val.jsonl"), rows("testset.jsonl", HERE)
    used = set()
    for r in rows("train.jsonl") + val + test:
        used.update(full.encode(r["text"]).ids)
    specials = {t["content"]: t["id"] for t in spec["added_tokens"]}
    keep = sorted(i for i, (piece, _) in enumerate(vocab) if i in specials.values() or i in used or allowed(piece))
    remap = {old: new for new, old in enumerate(keep)}
    print(f"vocabulary {len(vocab)} -> {len(keep)} pieces")
    word = model.encoder.embeddings.word_embeddings.weight.data[torch.tensor(keep)].clone()

    # --- quantize, then load the quantized values back into the model so evaluation sees exactly what ships ---
    tensors = {}
    def add(name, array):
        tensors[name] = np.ascontiguousarray(array)
    q, s = quantize(word); add("embeddings.word.q", q); add("embeddings.word.scale", s)
    word_back = torch.from_numpy(q.astype(np.float32) * s[:, None])
    emb = model.encoder.embeddings
    add("embeddings.position", emb.position_embeddings.weight.detach().numpy().astype(np.float32))
    add("embeddings.token_type", emb.token_type_embeddings.weight.detach().numpy()[0].astype(np.float32))
    add("embeddings.ln.weight", emb.LayerNorm.weight.detach().numpy()); add("embeddings.ln.bias", emb.LayerNorm.bias.detach().numpy())
    def linear(name, layer):
        q, s = quantize(layer.weight)
        add(f"{name}.q", q); add(f"{name}.scale", s); add(f"{name}.bias", layer.bias.detach().numpy().astype(np.float32))
        layer.weight.data = torch.from_numpy(q.astype(np.float32) * s[:, None])
    for i, block in enumerate(model.encoder.encoder.layer):
        p = f"layer{i}"
        linear(f"{p}.q", block.attention.self.query); linear(f"{p}.k", block.attention.self.key); linear(f"{p}.v", block.attention.self.value)
        linear(f"{p}.o", block.attention.output.dense)
        add(f"{p}.ln1.weight", block.attention.output.LayerNorm.weight.detach().numpy()); add(f"{p}.ln1.bias", block.attention.output.LayerNorm.bias.detach().numpy())
        linear(f"{p}.ffn1", block.intermediate.dense); linear(f"{p}.ffn2", block.output.dense)
        add(f"{p}.ln2.weight", block.output.LayerNorm.weight.detach().numpy()); add(f"{p}.ln2.bias", block.output.LayerNorm.bias.detach().numpy())
    add("head.weight", model.head.weight.detach().numpy().astype(np.float32)); add("head.bias", model.head.bias.detach().numpy().astype(np.float32))

    # --- evaluate the shipped (pruned + quantized) weights in PyTorch ---
    emb.word_embeddings = torch.nn.Embedding.from_pretrained(word_back, freeze=True)
    def encode(text):
        ids = full.encode(text).ids
        ids = ids[:MAX_LEN - 1] + ([ids[-1]] if len(ids) > MAX_LEN - 1 else [])  # keep </s> when truncating
        return [remap.get(i, remap[specials["<unk>"]]) for i in ids]
    def logits(texts):
        out = []
        with torch.no_grad():
            for t in texts:
                ids = torch.tensor([encode(t)])
                out.append(model(ids, torch.ones_like(ids)).numpy()[0])
        return np.stack(out)
    index = {l: i for i, l in enumerate(labels)}
    val_logits, test_logits = logits([r["text"] for r in val]), logits([r["text"] for r in test])
    val_target = np.array([index[r["label"]] for r in val])
    def nll(t):
        z = val_logits / t; z = z - z.max(1, keepdims=True); p = np.exp(z) / np.exp(z).sum(1, keepdims=True)
        return -np.log(p[np.arange(len(p)), val_target] + 1e-12).mean()
    temperature = float(min(np.arange(0.3, 3.01, 0.05), key=nll))
    print(f"shipped weights: validation {(val_logits.argmax(1) == val_target).mean():.3f}, "
          f"test {(test_logits.argmax(1) == np.array([index[r['label']] for r in test])).mean():.3f}, temperature {temperature:.2f}")

    # --- write the model file: 4-byte header length, JSON index, 8-byte-aligned tensors ---
    index_entries, blobs, offset = {}, [], 0
    for name, array in tensors.items():
        dtype = {np.dtype(np.int8): "int8", np.dtype(np.float32): "float32"}[array.dtype]
        data = array.tobytes()
        index_entries[name] = {"dtype": dtype, "shape": list(array.shape), "offset": offset}
        blobs.append(data + b"\0" * ((-len(data)) % 8)); offset += len(data) + ((-len(data)) % 8)
    header = json.dumps({"hidden": config.hidden_size, "heads": config.num_attention_heads, "layers": config.num_hidden_layers,
                         "eps": config.layer_norm_eps, "tensors": index_entries}).encode()
    header += b" " * ((-(len(header) + 4)) % 8)
    with open(APP / "intent-model.bin", "wb") as f:
        f.write(struct.pack("<I", len(header))); f.write(header)
        for blob in blobs: f.write(blob)
    tokenizer = {"vocab": [[vocab[i][0], vocab[i][1]] for i in keep], "unk": remap[specials["<unk>"]],
                 "bos": remap[specials["<s>"]], "eos": remap[specials["</s>"]]}
    (APP / "tokenizer.json").write_text(json.dumps(tokenizer, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    manifest = {"format": 1, "base": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0)",
                "labels": labels, "maxTokens": MAX_LEN, "temperature": round(temperature, 3), "files": {}}
    for name in ("intent-model.bin", "tokenizer.json"):
        manifest["files"][name] = hashlib.sha256((APP / name).read_bytes()).hexdigest()
    (APP / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    # Reference ids and logits for the JavaScript parity test (not shipped).
    parity = [{"text": r["text"], "label": r["label"], "ids": encode(r["text"]), "logits": [round(float(x), 4) for x in l]}
              for r, l in zip(test + val, np.concatenate([test_logits, val_logits]))]
    (WORK / "parity.json").write_text(json.dumps(parity, ensure_ascii=False), encoding="utf-8")
    size = sum((APP / n).stat().st_size for n in ("intent-model.bin", "tokenizer.json", "manifest.json"))
    print(f"wrote {APP}: {size / 2**20:.1f} MiB in total")

if __name__ == "__main__":
    main()

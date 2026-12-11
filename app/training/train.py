"""Fine-tunes the multilingual MiniLM encoder to classify AuraCrypt questions into intents.
Input: out/train.jsonl, out/val.jsonl, out/labels.json (from generate.py). Output: out/model/ (PyTorch)."""
import json, math, random, time
from pathlib import Path
import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer
from huggingface_hub import snapshot_download

HERE = Path(__file__).parent
OUT = HERE / "out"
BASE_ID = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
BASE_REVISION = "main"
MAX_LEN = 64
EPOCHS = 5
BATCH = 64
torch.manual_seed(2026); random.seed(2026)

class IntentModel(nn.Module):
    """Encoder + mean pooling + linear head. Exported to ONNX as-is."""
    def __init__(self, encoder, labels):
        super().__init__()
        self.encoder = encoder
        self.dropout = nn.Dropout(0.1)
        self.head = nn.Linear(encoder.config.hidden_size, labels)
    def forward(self, input_ids, attention_mask):
        hidden = self.encoder(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        mask = attention_mask.unsqueeze(-1).to(hidden.dtype)
        pooled = (hidden * mask).sum(1) / mask.sum(1).clamp(min=1e-9)
        return self.head(self.dropout(pooled))

def load(name):
    return [json.loads(line) for line in (OUT / name).read_text(encoding="utf-8").splitlines()]

def base_model():
    # safetensors and configs only: no pickled .bin weights are downloaded or loaded.
    return snapshot_download(BASE_ID, revision=BASE_REVISION, cache_dir=str(HERE / "models"),
                             allow_patterns=["*.json", "*.safetensors", "sentencepiece.bpe.model", "*.txt"])

def evaluate(model, tokenizer, rows, index, device):
    model.eval(); hits = 0
    with torch.no_grad():
        for i in range(0, len(rows), 256):
            batch = rows[i:i + 256]
            enc = tokenizer([r["text"] for r in batch], padding=True, truncation=True, max_length=MAX_LEN, return_tensors="pt").to(device)
            predicted = model(enc["input_ids"], enc["attention_mask"]).argmax(-1).tolist()
            hits += sum(p == index[r["label"]] for p, r in zip(predicted, batch))
    model.train()
    return hits / len(rows)

def main():
    device = "cuda" if torch.cuda.is_available() else "cpu"
    labels = json.loads((OUT / "labels.json").read_text(encoding="utf-8"))
    index = {label: i for i, label in enumerate(labels)}
    train, val = load("train.jsonl"), load("val.jsonl")
    path = base_model()
    tokenizer = AutoTokenizer.from_pretrained(path)
    model = IntentModel(AutoModel.from_pretrained(path, use_safetensors=True), len(labels)).to(device)
    optimizer = torch.optim.AdamW([
        {"params": model.encoder.parameters(), "lr": 4e-5},
        {"params": model.head.parameters(), "lr": 2e-3},
    ], weight_decay=0.01)
    steps = EPOCHS * math.ceil(len(train) / BATCH)
    warmup = int(0.06 * steps)
    schedule = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda s: min(1.0, (s + 1) / warmup) * max(0.0, (steps - s) / max(1, steps - warmup)))
    loss_fn = nn.CrossEntropyLoss(label_smoothing=0.1)  # softer confidences, so close calls ask for clarification
    scaler = torch.amp.GradScaler(enabled=device == "cuda")
    print(f"device {device}, {len(train)} train / {len(val)} val, {len(labels)} intents, {steps} steps")
    start = time.time(); best = -1.0
    for epoch in range(EPOCHS):
        random.shuffle(train)
        for i in range(0, len(train), BATCH):
            batch = train[i:i + BATCH]
            enc = tokenizer([r["text"] for r in batch], padding=True, truncation=True, max_length=MAX_LEN, return_tensors="pt").to(device)
            target = torch.tensor([index[r["label"]] for r in batch], device=device)
            with torch.autocast(device_type=device, dtype=torch.float16, enabled=device == "cuda"):
                loss = loss_fn(model(enc["input_ids"], enc["attention_mask"]), target)
            optimizer.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer); nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(optimizer); scaler.update(); schedule.step()
        accuracy = evaluate(model, tokenizer, val, index, device)
        print(f"epoch {epoch + 1}: loss {loss.item():.3f}, validation accuracy {accuracy:.3f}, {time.time() - start:.0f}s")
        if accuracy >= best:
            best = accuracy
            target_dir = OUT / "model"; target_dir.mkdir(exist_ok=True)
            torch.save(model.state_dict(), target_dir / "intent.pt")
            tokenizer.save_pretrained(target_dir)
            model.encoder.config.save_pretrained(target_dir)
            (target_dir / "labels.json").write_text(json.dumps(labels, ensure_ascii=False), encoding="utf-8")
    print(f"best validation accuracy {best:.3f}")

if __name__ == "__main__":
    main()

"""Builds the AuraCrypt assistant dataset from seeds.py: expands templates, adds realistic noise,
and writes out/train.jsonl, out/val.jsonl and out/labels.json. Deterministic (fixed seed)."""
import json, random, re, sys
from pathlib import Path
from seeds import GUIDES, CHAT

HERE = Path(__file__).parent
OUT = HERE / "out"
rng = random.Random(2026)
PER_TEMPLATE = 60      # cap on expansions kept from one template
TARGET = 2400          # training examples per intent after augmentation
VAL_SHARE = 0.1

def expand(template):
    """(a|b) chooses one option, [a|b] is optional. Innermost groups first."""
    match = re.search(r"\(([^()\[\]]*)\)|\[([^()\[\]]*)\]", template)
    if not match:
        return [re.sub(r"\s+", " ", template).strip()]
    options = match.group(1).split("|") if match.group(1) is not None else [""] + match.group(2).split("|")
    result = []
    for option in options:
        result += expand(template[:match.start()] + option + template[match.end():])
    return result

# ---------- noise ----------
QWERTY = "qwertyuiop asdfghjkl zxcvbnm".split()
NEAR = {c: (row[i - 1:i] + row[i + 1:i + 2]) for row in QWERTY for i, c in enumerate(row)}
def typo(word):
    if len(word) < 4 or not word.isascii():
        return word
    i = rng.randrange(1, len(word) - 1)
    kind = rng.random()
    if kind < 0.3: return word[:i] + word[i + 1:]                              # dropped letter
    if kind < 0.55: return word[:i] + word[i + 1] + word[i] + word[i + 2:]       # swapped letters
    if kind < 0.75: return word[:i] + word[i] + word[i:]                         # doubled letter
    near = NEAR.get(word[i], "")
    return word[:i] + (rng.choice(near) if near else word[i]) + word[i + 1:]     # neighbouring key

AR_SWAPS = [("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ة", "ه"), ("ى", "ي"), ("ؤ", "و"), ("ئ", "ي")]
def arabic_variant(text):
    for a, b in AR_SWAPS:
        if a in text and rng.random() < 0.5:
            text = text.replace(a, b)
    if rng.random() < 0.15:  # a dropped or doubled letter in one word
        words = text.split()
        k = rng.randrange(len(words))
        w = words[k]
        if len(w) > 3:
            i = rng.randrange(1, len(w) - 1)
            words[k] = w[:i] + w[i + 1:] if rng.random() < 0.5 else w[:i] + w[i] + w[i:]
        text = " ".join(words)
    if rng.random() < 0.05:
        text = text.replace("ا", "ـا", 1)  # tatweel
    return text

ARABIZI = [("3", "a"), ("7", "h"), ("5", "kh"), ("2", "a"), ("sh", "ch"), ("ee", "i"), ("oo", "u"), ("ou", "u")]
def arabizi_variant(text):
    for a, b in ARABIZI:
        if a in text and rng.random() < 0.3:
            text = text.replace(a, b)
    return " ".join(typo(w) if rng.random() < 0.1 else w for w in text.split())

PREFIX = {
    "en": ["", "", "", "hey ", "hi, ", "please ", "pls ", "quick question: ", "can you tell me ", "i need help: ", "auracrypt: ", "so ", "um ", "hello, "],
    "ar": ["", "", "", "لو سمحت ", "ممكن ", "سؤال: ", "مرحبا ", "يا مساعد ", "سؤال بسيط: ", "عندي سؤال: ", "من فضلك "],
    "arabizi": ["", "", "", "law sama7t ", "momken ", "su2al: ", "salam ", "marhaba "],
}
SUFFIX = {
    "en": ["", "", "", "?", "??", " please", " pls", "!", " thanks", "...", " in auracrypt", " in this app"],
    "ar": ["", "", "", "؟", "?", "؟؟", " لو سمحت", " بالبرنامج", " في التطبيق", " شكرا", "!"],
    "arabizi": ["", "", "", "?", " law sama7t", " plz", " shokran"],
}

# Arabic speakers mix in English or transliterated app words; longer phrases first.
AR_LOANWORDS = [("كلمة السر", ["الباسورد", "الباسوورد", "password"]), ("كلمة المرور", ["الباسورد", "password"]),
                ("النسخة الاحتياطية", ["الباك اب", "ال backup"]), ("نسخة احتياطية", ["باك اب", "backup"]),
                ("فك التشفير", ["الديكربت", "decrypt"]), ("الخزنة", ["الفولت", "ال vault", "الـ Vault"]), ("خزنة", ["فولت", "vault", "Vault"]),
                ("الملفات", ["الفايلات", "ال files"]), ("ملفات", ["فايلات", "files"]), ("الملف", ["الفايل", "ال file"]), ("ملف", ["فايل", "file"]),
                ("المفتاح", ["الكي", "ال key"]), ("مفتاح", ["كي", "key"]), ("تشفير", ["انكربت", "encrypt"])]
ARABIZI_LOANWORDS = [("5azna", ["vault", "fault"]), ("khazna", ["vault"]), ("malafat", ["files", "fileat"]), ("malaf", ["file"]),
                     ("mifta7", ["key"]), ("moftah", ["key"]), ("tashfeer", ["encrypt", "encryption"])]
def loanwords(text, table):
    for word, options in table:
        if word in text and rng.random() < 0.35:
            text = text.replace(word, rng.choice(options))
    return text

def noisy(text, lang, chat):
    if not chat and lang in ("ar", "arabizi"):
        text = loanwords(text, AR_LOANWORDS if lang == "ar" else ARABIZI_LOANWORDS)
    if not chat or rng.random() < 0.3:
        text = rng.choice(PREFIX[lang]) + text + rng.choice(SUFFIX[lang])
    if lang == "en":
        words = [typo(w) if rng.random() < 0.12 else w for w in text.split()]
        text = " ".join(words)
        case = rng.random()
        if case < 0.15: text = text.capitalize()
        elif case < 0.2: text = text.upper()
        elif case < 0.3: text = text.title()
    elif lang == "ar":
        text = arabic_variant(text)
    else:
        text = arabizi_variant(text)
    return re.sub(r"\s+", " ", text).strip()

# ---------- build ----------
def bases(spec):
    """All distinct expansions per language, capped per template."""
    out = []
    for lang, templates in spec.items():
        for template in templates:
            options = sorted(set(expand(template.replace("\\", ""))))
            rng.shuffle(options)
            out += [(text, lang) for text in options[:PER_TEMPLATE] if text]
    return out

def key(text):
    """Comparison form: lowercase, no punctuation, unified Arabic letter variants."""
    text = re.sub(r"[^\w\s]", " ", text.lower())
    for a, b in AR_SWAPS + [("ـ", "")]:
        text = text.replace(a, b)
    return " ".join(text.split())

def main():
    OUT.mkdir(exist_ok=True)
    intents = {**GUIDES, **CHAT}
    labels = list(intents)
    train, val, stats = [], [], {}
    # No test sentence of 4+ words may appear in training data, even after noise. Shorter ones ("help", "ok", "في أمان الله")
    # are a closed list of set phrases the assistant must know verbatim; evaluate.cjs reports them separately.
    held_out = {key(json.loads(l)["text"]) for name in ("testset.jsonl", "final-testset.jsonl", "final-testset-2.jsonl", "final-testset-3.jsonl", "final-testset-4.jsonl", "final-testset-5.jsonl", "final-testset-6.jsonl", "final-testset-7.jsonl")
                if (HERE / name).exists()
                for l in (HERE / name).read_text(encoding="utf-8").splitlines() if l.strip()}
    held_out = {text for text in held_out if len(text.split()) >= 4}
    leaks = 0
    for label, spec in intents.items():
        items = sorted(set(bases(spec)))
        before = len(items)
        items = [(t, l) for t, l in items if key(t) not in held_out]
        leaks += before - len(items)
        rng.shuffle(items)
        cut = max(1, int(len(items) * VAL_SHARE))
        held, kept = items[:cut], items[cut:]
        chat = label in CHAT
        rows = [{"text": t, "label": label, "lang": l} for t, l in kept]
        seen = {r["text"] for r in rows}
        tries = 0
        while len(rows) < TARGET and tries < TARGET * 20:
            tries += 1
            text, lang = rng.choice(kept)
            variant = noisy(text, lang, chat)
            if variant and variant not in seen and key(variant) not in held_out:
                seen.add(variant)
                rows.append({"text": variant, "label": label, "lang": lang})
        train += rows
        val += [{"text": v, "label": label, "lang": l} for t, l in held
                for v in [noisy(t, l, chat) if rng.random() < 0.5 else t] if key(v) not in held_out]
        stats[label] = (len(items), len(rows), len(held))
    rng.shuffle(train)
    for name, rows in (("train", train), ("val", val)):
        with open(OUT / f"{name}.jsonl", "w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
    (OUT / "labels.json").write_text(json.dumps(labels, ensure_ascii=False, indent=1), encoding="utf-8")
    langs = {}
    for row in train:
        langs[row["lang"]] = langs.get(row["lang"], 0) + 1
    print(f"{len(labels)} intents, {len(train)} training and {len(val)} validation examples; by language {langs}")
    print(f"removed {leaks} generated phrasings identical to a test sentence")
    thin = [f"{k}({v[0]} bases)" for k, v in stats.items() if v[0] < 40]
    if thin:
        print("intents with few distinct base phrasings:", ", ".join(thin))

if __name__ == "__main__":
    sys.exit(main())

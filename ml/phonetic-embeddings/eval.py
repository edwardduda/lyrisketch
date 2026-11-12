import argparse
import csv
import json
import random
import sys
from collections import defaultdict
from pathlib import Path

import torch
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from train import EmbeddingModel, collate, pick_device

QUERIES = [
    "night",
    "fight",
    "love",
    "gate",
    "fire",
    "'cause",
    "street",
    "rain",
    "time",
    "home",
    "moon",
    "walk",
    "heart",
    "cat",
]


VOWELS = set("aeiouɑæəɛɪɔʊɝ")


def rhyme_key(phon):
    """Perfect-rhyme key: from the last primary-stressed vowel to the end (night/ignite -> aɪt)."""
    k = phon.rfind("ˈ")
    s = (phon[k + 1 :] if k >= 0 else phon).replace("ˌ", "")
    for i, ch in enumerate(s):
        if ch in VOWELS:
            return s[i:]
    return s


def stressed_vowel(phon):
    """Assonance key: just the stressed vowel (diphthongs kept whole), e.g. night/time -> aɪ."""
    key = rhyme_key(phon)
    end = 0
    while end < len(key) and key[end] in VOWELS:
        end += 1
    return key[:end] or key


def load_rows(csv_path, vocab, phon_column, max_len, reverse=False):
    unk_id = vocab.get("<unk>", 1)
    rows = []
    with Path(csv_path).open(newline="", encoding="utf-8") as f:
        for raw in csv.DictReader(f):
            phon = raw.get(phon_column) or raw.get("phon")
            word = raw.get("word")
            if not phon or not word:
                continue
            tokens = [vocab.get(ch, unk_id) for ch in phon]
            if reverse:
                tokens = tokens[::-1]
            tokens = tokens[:max_len]
            if not tokens:
                continue
            rows.append(
                {
                    "word": word,
                    "phon": phon,
                    "end": raw.get("end", ""),
                    "ids": torch.tensor(tokens, dtype=torch.long),
                }
            )
    return rows


def load_checkpoint(here, cfg, device, ckpt_name):
    output_dir = here / cfg["output_dir"]
    if ckpt_name:
        path = Path(ckpt_name)
        if not path.is_absolute():
            path = here / ckpt_name if (here / ckpt_name).exists() else output_dir / ckpt_name
    else:
        path = output_dir / "best.pt"
        if not path.exists():
            epochs = sorted(output_dir.glob("epoch-*.pt"))
            if not epochs:
                raise FileNotFoundError(f"no checkpoints in {output_dir}")
            path = epochs[-1]
    ckpt = torch.load(path, map_location=device)
    return path, ckpt


def ids_to_phon(token_ids, id_to_token, padding_idx=0):
    chars = []
    for idx in token_ids.tolist():
        if idx == padding_idx:
            continue
        chars.append(id_to_token.get(idx, "?"))
    return "".join(chars)


def edit_distance(a, b):
    if a == b:
        return 0
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        curr = [i]
        for j, cb in enumerate(b, start=1):
            ins = curr[j - 1] + 1
            delete = prev[j] + 1
            sub = prev[j - 1] + (ca != cb)
            curr.append(min(ins, delete, sub))
        prev = curr
    return prev[-1]


@torch.no_grad()
def encode_rows(model, rows, device, batch_size):
    model.eval()
    zs = []
    for start in range(0, len(rows), batch_size):
        batch = [row["ids"] for row in rows[start : start + batch_size]]
        token_ids = collate(batch).to(device)
        zs.append(model.encode(token_ids).cpu())
    return torch.cat(zs, dim=0)


@torch.no_grad()
def greedy_decode(model, token_ids):
    z = model.encode(token_ids)
    batch, steps = token_ids.shape
    decoder = torch.full(
        (batch, 1),
        model.bos_idx,
        device=token_ids.device,
        dtype=token_ids.dtype,
    )
    preds = []
    for _ in range(steps):
        logits = model.decode(decoder, z)
        nxt = logits[:, -1].argmax(dim=-1)
        preds.append(nxt)
        decoder = torch.cat([decoder, nxt.unsqueeze(1)], dim=1)
    return torch.stack(preds, dim=1)


def reconstruction_scores(model, rows, device, batch_size, id_to_token, padding_idx, reverse=False):
    exact = 0
    cer_sum = 0.0
    for start in range(0, len(rows), batch_size):
        chunk = rows[start : start + batch_size]
        token_ids = collate([row["ids"] for row in chunk]).to(device)
        pred_ids = greedy_decode(model, token_ids)
        lengths = token_ids.ne(padding_idx).sum(dim=1)
        for i, row in enumerate(chunk):
            length = int(lengths[i])
            pred = ids_to_phon(pred_ids[i, :length], id_to_token, padding_idx)
            if reverse:
                pred = pred[::-1]  # decoder emits end-first; flip back to compare
            gold = row["phon"]
            exact += pred == gold
            cer_sum += edit_distance(pred, gold) / max(len(gold), 1)
    n = max(len(rows), 1)
    return exact / n, cer_sum / n


def rhyme_at_k(rows, z, k=10, key_fn=rhyme_key):
    sim = z @ z.T
    sim.fill_diagonal_(float("-inf"))
    k = min(k, max(len(rows) - 1, 1))
    top = sim.topk(k, dim=1).indices
    by_end = defaultdict(list)
    keys = [key_fn(row["phon"]) for row in rows]
    for i, key in enumerate(keys):
        if key:
            by_end[key].append(i)

    hits = 0
    eligible = 0
    for i, key in enumerate(keys):
        partners = [j for j in by_end.get(key, []) if j != i]
        if not partners:
            continue
        eligible += 1
        retrieved = set(top[i].tolist())
        if retrieved.intersection(partners):
            hits += 1
    return hits / max(eligible, 1), eligible


def print_neighbors(rows, z, queries, k=5):
    by_word = defaultdict(list)
    for i, row in enumerate(rows):
        by_word[row["word"]].append(i)
    sim = z @ z.T
    print("\n[neighbors]")
    for word in queries:
        indexes = by_word.get(word)
        if not indexes:
            print(f"  {word:12} not in eval.csv")
            continue
        i = indexes[0]
        scores = sim[i].clone()
        scores[i] = float("-inf")
        top = scores.topk(min(k, len(rows) - 1)).indices.tolist()
        neighbors = ", ".join(
            f"{rows[j]['word']} ({rows[j]['phon']})" for j in top
        )
        print(f"  {word:12} {rows[i]['phon']:16} {neighbors}")


def build_eval_csv(here, cfg):
    src = here / cfg["data"]["csv_path"]
    dst = here / cfg["data"]["eval_csv_path"]
    frac = cfg["data"].get("eval_frac", 0.1)
    seed = cfg["train"]["seed"]

    with src.open(newline="", encoding="utf-8") as f:
        rows = [r for r in csv.DictReader(f) if r.get("word") and r.get("phon")]

    words = sorted({r["word"] for r in rows})
    word_set = set(words)
    forced = [w for w in QUERIES if w in word_set]
    remaining = [w for w in words if w not in set(forced)]
    rng = random.Random(seed)
    rng.shuffle(remaining)
    n_eval = max(len(forced), int(len(words) * frac))
    eval_words = set(forced + remaining[: n_eval - len(forced)])
    eval_rows = [r for r in rows if r["word"] in eval_words]
    eval_rows.sort(key=lambda r: (r["word"], r["phon"]))

    fields = ["word", "phon", "syl", "start", "end"]
    with dst.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(eval_rows)
    print(f"wrote {dst} ({len(eval_words)} words, {len(eval_rows)} rows)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--build", action="store_true", help="rebuild eval.csv from the dictionary")
    parser.add_argument("--ckpt", default="", help="checkpoint filename in output_dir, or a path like checkpoints/best.pt (default: output_dir/best.pt)")
    parser.add_argument("--k", type=int, default=10)
    args = parser.parse_args()

    here = Path(__file__).resolve().parent
    cfg = yaml.safe_load(here.joinpath("config.yaml").open())

    if args.build:
        build_eval_csv(here, cfg)
        return

    vocab = json.loads(here.joinpath(cfg["data"]["vocab_path"]).read_text())
    id_to_token = {int(idx): token for token, idx in vocab.items()}
    device = pick_device(cfg["device"])
    ckpt_path, ckpt = load_checkpoint(here, cfg, device, args.ckpt)
    saved = ckpt.get("config", cfg)
    # direction comes from the checkpoint, so old forward checkpoints still score correctly
    reverse = saved["data"].get("reverse", False)

    model = EmbeddingModel(
        vocab_size=len(vocab),
        max_len=saved["data"]["max_len"],
        **saved["model"],
    ).to(device)
    model.load_state_dict(ckpt["model"])
    model.eval()

    rows = load_rows(
        here / cfg["data"]["eval_csv_path"],
        vocab,
        cfg["data"]["phon_column"],
        saved["data"]["max_len"],
        reverse=reverse,
    )
    if not rows:
        raise SystemExit("eval.csv is empty; run python eval.py --build")

    batch_size = cfg["train"]["batch_size"]
    z = encode_rows(model, rows, device, batch_size)
    exact, cer = reconstruction_scores(
        model,
        rows,
        device,
        batch_size,
        id_to_token,
        saved["model"]["padding_idx"],
        reverse=reverse,
    )
    rhyme, eligible = rhyme_at_k(rows, z, k=args.k, key_fn=rhyme_key)
    assonance, eligible_v = rhyme_at_k(rows, z, k=args.k, key_fn=stressed_vowel)

    print(f"checkpoint: {ckpt_path}  (reverse={reverse})")
    print(f"eval rows: {len(rows)}")
    print(f"exact_match: {exact:.3f}")
    print(f"cer: {cer:.3f}")
    print(f"rhyme@{args.k}: {rhyme:.3f}  ({eligible} queries with a perfect-rhyme partner)")
    print(f"assonance@{args.k}: {assonance:.3f}  ({eligible_v} queries with a same-stressed-vowel partner)")
    print_neighbors(rows, z, QUERIES)


if __name__ == "__main__":
    main()

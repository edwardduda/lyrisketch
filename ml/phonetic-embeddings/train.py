import csv
import json
from datetime import datetime
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F
import yaml
from torch.nn.utils.rnn import pad_sequence
from torch.optim import AdamW
from torch.utils.data import DataLoader, Dataset, random_split
from torch.utils.tensorboard import SummaryWriter


class EncoderBlock(nn.Module):
    def __init__(self, d_model, nhead, dim_feedforward, dropout):
        super().__init__()
        self.self_attn = nn.MultiheadAttention(
            d_model, nhead, dropout=dropout, batch_first=True
        )
        self.ff = nn.Sequential(
            nn.Linear(d_model, dim_feedforward),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(dim_feedforward, d_model),
            nn.Dropout(dropout),
        )
        self.norm1 = nn.LayerNorm(d_model)
        self.norm2 = nn.LayerNorm(d_model)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x, key_padding_mask=None):
        attn_out, _ = self.self_attn(x, x, x, key_padding_mask=key_padding_mask)
        x = self.norm1(x + self.dropout(attn_out))
        x = self.norm2(x + self.ff(x))
        return x

class DecoderBlock(nn.Module):
    def __init__(self, d_model, nhead, dim_feedforward, dropout):
        super().__init__()
        self.self_attn = nn.MultiheadAttention(
            d_model, nhead, dropout=dropout, batch_first=True
        )
        self.cross_attn = nn.MultiheadAttention(
            d_model, nhead, dropout=dropout, batch_first=True
        )
        self.ff = nn.Sequential(
            nn.Linear(d_model, dim_feedforward),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(dim_feedforward, d_model),
            nn.Dropout(dropout),
        )
        self.norm1 = nn.LayerNorm(d_model)
        self.norm2 = nn.LayerNorm(d_model)
        self.norm3 = nn.LayerNorm(d_model)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x, memory, tgt_mask=None, tgt_key_padding_mask=None):
        attn_out, _ = self.self_attn(
            x, x, x, attn_mask=tgt_mask, key_padding_mask=tgt_key_padding_mask
        )
        x = self.norm1(x + self.dropout(attn_out))
        cross_out, _ = self.cross_attn(x, memory, memory)
        x = self.norm2(x + self.dropout(cross_out))
        x = self.norm3(x + self.ff(x))
        return x

class EmbeddingModel(nn.Module):
    def __init__(
        self,
        vocab_size,
        d_model,
        nhead,
        num_layers,
        dim_feedforward,
        dropout,
        padding_idx,
        max_len,
    ):
        super().__init__()
        self.padding_idx = padding_idx
        self.bos_idx = vocab_size
        self.embed = nn.Embedding(vocab_size + 1, d_model, padding_idx=padding_idx)
        self.pos = nn.Embedding(max_len, d_model)
        self.encoder_layers = nn.ModuleList(
            [
                EncoderBlock(d_model, nhead, dim_feedforward, dropout)
                for _ in range(num_layers)
            ]
        )
        self.decoder_layers = nn.ModuleList(
            [
                DecoderBlock(d_model, nhead, dim_feedforward, dropout)
                for _ in range(num_layers)
            ]
        )
        self.out = nn.Linear(d_model, vocab_size)

    def encode(self, token_ids):
        positions = torch.arange(token_ids.size(1), device=token_ids.device)
        x = self.embed(token_ids) + self.pos(positions)
        pad_mask = token_ids.eq(self.padding_idx)
        for layer in self.encoder_layers:
            x = layer(x, key_padding_mask=pad_mask)
        keep = (~pad_mask).unsqueeze(-1)
        pooled = (x * keep).sum(dim=1) / keep.sum(dim=1).clamp(min=1)
        z = F.normalize(pooled, dim=-1)
        return z

    def decode(self, decoder_ids, z):
        positions = torch.arange(decoder_ids.size(1), device=decoder_ids.device)
        x = self.embed(decoder_ids) + self.pos(positions)
        memory = z.unsqueeze(1)
        tgt_mask = torch.triu(
            torch.ones(
                decoder_ids.size(1),
                decoder_ids.size(1),
                device=decoder_ids.device,
                dtype=torch.bool,
            ),
            diagonal=1,
        )
        pad_mask = decoder_ids.eq(self.padding_idx)
        for layer in self.decoder_layers:
            x = layer(x, memory, tgt_mask=tgt_mask, tgt_key_padding_mask=pad_mask)
        return self.out(x)

    def forward(self, token_ids):
        z = self.encode(token_ids)
        bos = torch.full(
            (token_ids.size(0), 1),
            self.bos_idx,
            device=token_ids.device,
            dtype=token_ids.dtype,
        )
        decoder_ids = torch.cat([bos, token_ids[:, :-1]], dim=1)
        logits = self.decode(decoder_ids, z)
        return z, logits

def load_eval_words(csv_path):
    path = Path(csv_path)
    if not path.exists():
        return set()
    with path.open(newline="", encoding="utf-8") as f:
        return {row["word"] for row in csv.DictReader(f) if row.get("word")}


class PhonDataset(Dataset):
    def __init__(self, csv_path, vocab, phon_column, max_len, exclude_words=None, reverse=False):
        self.vocab = vocab
        self.unk_id = vocab.get("<unk>", 1)
        self.max_len = max_len
        exclude_words = exclude_words or set()
        self.ids = []
        with Path(csv_path).open(newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                if row.get("word") in exclude_words:
                    continue
                phon = row.get(phon_column)
                if not phon:
                    continue
                tokens = [vocab.get(ch, self.unk_id) for ch in phon]
                if reverse:
                    # reverse before truncating so long words lose their start, not their rhyme
                    tokens = tokens[::-1]
                tokens = tokens[:max_len]
                if tokens:
                    self.ids.append(torch.tensor(tokens, dtype=torch.long))

    def __len__(self):
        return len(self.ids)

    def __getitem__(self, index):
        return self.ids[index]


def collate(batch):
    return pad_sequence(batch, batch_first=True, padding_value=0)

def pick_device(name):
    if name == "auto":
        if torch.cuda.is_available():
            return torch.device("cuda")
        if torch.backends.mps.is_available():
            return torch.device("mps")
        return torch.device("cpu")
    return torch.device(name)


def reconstruction_loss(logits, token_ids, padding_idx):
    return F.cross_entropy(
        logits.reshape(-1, logits.size(-1)),
        token_ids.reshape(-1),
        ignore_index=padding_idx,
    )


@torch.no_grad()
def evaluate(model, loader, device, padding_idx):
    model.eval()
    total = 0.0
    n = 0
    for token_ids in loader:
        token_ids = token_ids.to(device)
        _, logits = model(token_ids)
        total += reconstruction_loss(logits, token_ids, padding_idx).item()
        n += 1
    model.train()
    return total / max(n, 1)

def main():
    here = Path(__file__).resolve().parent
    cfg = yaml.safe_load(here.joinpath("config.yaml").open())
    vocab = json.loads(here.joinpath(cfg["data"]["vocab_path"]).read_text())
    train_cfg = cfg["train"]

    torch.manual_seed(train_cfg["seed"])
    device = pick_device(cfg["device"])

    eval_words = load_eval_words(here / cfg["data"].get("eval_csv_path", "eval.csv"))
    dataset = PhonDataset(
        csv_path=here / cfg["data"]["csv_path"],
        vocab=vocab,
        phon_column=cfg["data"]["phon_column"],
        max_len=cfg["data"]["max_len"],
        exclude_words=eval_words,
        reverse=cfg["data"].get("reverse", False),
    )
    if eval_words:
        print(f"excluded {len(eval_words)} eval words ({len(dataset)} remaining rows)")
    val_frac = train_cfg.get("val_frac", 0.1)
    n_val = max(1, int(len(dataset) * val_frac))
    n_train = len(dataset) - n_val
    if n_train < 1:
        raise ValueError("val_frac leaves no training samples")
    train_ds, val_ds = random_split(
        dataset,
        [n_train, n_val],
        generator=torch.Generator().manual_seed(train_cfg["seed"]),
    )
    loader = DataLoader(
        train_ds,
        batch_size=train_cfg["batch_size"],
        shuffle=True,
        num_workers=train_cfg["num_workers"],
        collate_fn=collate,
        drop_last=True,
    )
    val_loader = DataLoader(
        val_ds,
        batch_size=train_cfg["batch_size"],
        shuffle=False,
        num_workers=train_cfg["num_workers"],
        collate_fn=collate,
    )

    model = EmbeddingModel(
        vocab_size=len(vocab),
        max_len=cfg["data"]["max_len"],
        **cfg["model"],
    ).to(device)
    optimizer = AdamW(
        model.parameters(),
        lr=train_cfg["lr"],
        weight_decay=train_cfg["weight_decay"],
    )

    output_dir = here / cfg["output_dir"]
    output_dir.mkdir(parents=True, exist_ok=True)
    run_name = datetime.now().strftime("%Y%m%d-%H%M%S")
    log_dir = here / cfg["log_dir"] / run_name
    log_dir.mkdir(parents=True, exist_ok=True)
    writer = SummaryWriter(log_dir=str(log_dir))
    print(f"tensorboard log dir: {log_dir}")
    log_interval = train_cfg.get("log_interval", 50)

    padding_idx = cfg["model"]["padding_idx"]
    patience = train_cfg.get("patience", 3)
    min_delta = train_cfg.get("min_delta", 0.0)
    best_val = float("inf")
    bad_epochs = 0

    model.train()
    global_step = 0
    try:
        for epoch in range(1, train_cfg["epochs"] + 1):
            running = 0.0
            epoch_loss = 0.0
            for step, token_ids in enumerate(loader, start=1):
                token_ids = token_ids.to(device)
                _, logits = model(token_ids)
                loss = reconstruction_loss(logits, token_ids, padding_idx)

                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(model.parameters(), train_cfg["grad_clip"])
                optimizer.step()

                global_step += 1
                loss_value = loss.item()
                running += loss_value
                epoch_loss += loss_value
                writer.add_scalar("train/loss", loss_value, global_step)
                writer.add_scalar("train/lr", optimizer.param_groups[0]["lr"], global_step)

                if step % log_interval == 0:
                    avg = running / log_interval
                    print(f"epoch {epoch} step {step}/{len(loader)} loss {avg:.4f}")
                    writer.add_scalar("train/loss_avg", avg, global_step)
                    running = 0.0

            epoch_avg = epoch_loss / max(len(loader), 1)
            val_loss = evaluate(model, val_loader, device, padding_idx)
            writer.add_scalar("train/epoch_loss", epoch_avg, epoch)
            writer.add_scalar("val/epoch_loss", val_loss, epoch)
            writer.flush()
            print(f"epoch {epoch} train_loss {epoch_avg:.4f} val_loss {val_loss:.4f}")

            ckpt = output_dir / f"epoch-{epoch:02d}.pt"
            payload = {
                "epoch": epoch,
                "model": model.state_dict(),
                "vocab": vocab,
                "config": cfg,
                "val_loss": val_loss,
            }
            torch.save(payload, ckpt)
            print(f"saved {ckpt}")

            if val_loss < best_val - min_delta:
                best_val = val_loss
                bad_epochs = 0
                best_path = output_dir / "best.pt"
                torch.save({**payload, "best_val_loss": best_val}, best_path)
                print(f"saved {best_path}")
            else:
                bad_epochs += 1
                if bad_epochs >= patience:
                    print(f"early stop at epoch {epoch} (best val {best_val:.4f})")
                    break
    finally:
        writer.close()


if __name__ == "__main__":
    main()

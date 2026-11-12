import pandas as pd
import json
import openpyxl
import pyarrow.parquet as pq
import torch

class DataLoader:
    def __init__(self, file_path: str):
        self.file_path = file_path
    
    def load_csv(self):
        return pd.read_csv(self.file_path)
    
    def load_json(self):
        return pd.read_json(self.file_path)
    
    def load_excel(self):
        return pd.read_excel(self.file_path)
    
    def load_parquet(self):
        return pd.read_parquet(self.file_path)
    
    def remove_missing_val(self, df):
        before = len(df)
        try:
            cleaned = df.dropna()
        except Exception as e:
            raise RuntimeError("remove_missing_val failed") from e
        
        removed = before - len(cleaned)
        print(f"Removed {removed} rows from dataset")

        return cleaned
    
class Tokenizer:
    def __init__(self, df):
        self.df = df
        self.pad = "<pad>"
        self.unk = "<unk>"
        self.token_to_id = {self.pad: 0, self.unk : 1}


    def initialize_tk(self):
        for phon in self.df["phon"]:
            for ch in str(phon):
                if ch not in self.token_to_id:
                    self.token_to_id[ch] = len(self.token_to_id)
        return self.token_to_id
    
    def save(self, path="vocab.json"):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(self.token_to_id, f, ensure_ascii=False, indent=2)

    def load(self, path="vocab.json"):
        with open(path, encoding="utf-8") as f:
            self.token_to_id = json.load(f)
        return self.token_to_id

def main():
    dl = DataLoader("/Users/edwardduda/Desktop/songcraft/ml/phonetic-embeddings/phoneticDictionary.csv")

    df = dl.load_csv()
    df = dl.remove_missing_val(df)

    tokenizer = Tokenizer(df)
    tokenizer.initialize_tk()
    tokenizer.save()
    
main()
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
        return df.dropna()
    
class Tokenizer:
    def __init__(self, df):
        self.df = df

    def initialize_tk(df):

        
        return
def main():
    dl = DataLoader("/Users/edwardduda/Desktop/songcraft/ml/phonetic-embeddings/phoneticDictionary.csv")

    df = dl.load_csv()
    print(df.isna().sum())
    print(df[df.isna().any(axis=1)])

main()
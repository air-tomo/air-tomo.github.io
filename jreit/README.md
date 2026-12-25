# J-REIT 利回りランキング

J-REIT の株価を取り、利回りのグラフを付けたページを作る。

- 公開先: https://air-tomo.github.io/jreit/output/ （以前の `/output/` で開くと、ここへ転送される）
- 自動更新: `.github/workflows/daily_update.yml`

| 場所 | 中身 |
|---|---|
| `get_tickers.py` | 銘柄の一覧を取り、`jreit_list.csv` に書く |
| `fetch_data.py` | 株価を取り、`data/raw/` に書く |
| `build.py` | `templates/` を使って `output/` にページを作る |

手元で動かすときは、このフォルダの中で実行する。

```
cd jreit
python get_tickers.py && python fetch_data.py && python build.py
```

# CourtSide のバウンド・打球の公開ベンチマークで、バウンド検出（`cut/overlay.js` の findBounces）を測る

データ: [David-dsv/tennis-bounce-hit-benchmark](https://github.com/David-dsv/tennis-bounce-hit-benchmark)（CC BY 4.0）。
8 本（放送・素人の固定カメラ・低い位置・コート脇のスマホ）、1 コマ単位のバウンドと打球の正解。動画は付いておらず、
向こうの球の追跡結果（コマごとの球の位置）と選手の姿勢だけ。リポジトリには入れず、使うときに clone する。

- コートの角は動画がないので、選手の足首の位置と背の高さ（1.8 m と仮定）から大まかに決める（`court_from_pose.py`）。
  コート脇から撮った felix は台形の仮定が合わない
- 判定は向こうの README と同じ決まり（0.15 秒以内で 1 対 1、近い順。serve・toss・far・dead などの印のついたバウンドは数えない）を、
  自分で書いた `score.py` で（向こうのスクリプトは動かしていない）

| | P | R | F1 |
|---|---|---|---|
| findBounces（打球の時刻なし） | 0.89 | 0.66 | **0.76** |
| findBounces（打球の時刻あり、正解の打球で代用） | 0.92 | 0.66 | **0.77** |
| 向こうの論文の方式（同梱の出力） | 0.80 | 0.64 | 0.71 |

- 向こうの test の 4 本だけなら、こちら 43 個・向こう 36 個を当てた（見逃し 28 個・35 個）
- 横の速さが急に変わる所（打球）をバウンドから外す条件を足して、余計が大きく減った（P 0.68 → 0.89、2026-12-04）
- 見逃しのほとんどは、そもそも球が追えていないところ（その前後で位置がない・止まったまま）。バウンドの見つけ方より球の追跡が上限

```
git clone --depth 1 https://github.com/David-dsv/tennis-bounce-hit-benchmark /tmp/bhb
python3 court_from_pose.py /tmp/bhb && node run.js nohit /tmp/bhb && node run.js gthit /tmp/bhb
python3 score.py /tmp/bhb nohit gthit paper
```

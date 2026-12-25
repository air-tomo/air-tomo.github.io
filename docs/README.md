# このリポジトリの地図

やりたいことから、見る場所を探すためのページ。

## 🎾 テニス（Tennis Replay）

試合の動画から、ポイントの間の待ち時間を取り除くアプリ。

| 見たいもの | 場所 |
|---|---|
| iOS / Android アプリ | [`apps/cut-app/`](../apps/cut-app/) |
| 紹介ページ・プライバシーポリシー | [`tennis/`](../tennis/) → https://air-tomo.github.io/tennis/ |
| 改善計画とテスト結果 | [`docs/tennis-plan.md`](tennis-plan.md) |
| ボール・コートの解析ツール | [`golf-swing-app/tools/court3d/`](../golf-swing-app/tools/court3d/) |
| 公開試合での採点 | [`golf-swing-app/tools/public_eval/`](../golf-swing-app/tools/public_eval/) |

## ⛳ ゴルフ（Golf Replay）

練習の動画から、スイングだけを切り出すアプリ。

| 見たいもの | 場所 |
|---|---|
| iOS / Android アプリ | [`apps/golf-app/`](../apps/golf-app/) |
| 紹介ページ・プライバシーポリシー | [`golf/`](../golf/) → https://air-tomo.github.io/golf/ |
| ストア掲載文の下書き | [`handoff/specs/golf-replay-store.md`](../handoff/specs/golf-replay-store.md) |

## 🎾⛳ テニスとゴルフの共通部分

| 見たいもの | 場所 |
|---|---|
| 両方のアプリの中身（ブラウザ版） | [`cut/`](../cut/) → https://air-tomo.github.io/cut/ |
| Mac 版（名前は golf だが、テニスも入っている） | [`golf-swing-app/`](../golf-swing-app/) |
| テスト | [`tests/`](../tests/) |

`cut/` を直すと、**テニスとゴルフの両方のアプリに影響する**。

## 🎬 動画・note

ここにあるのは制作の仕様と依頼だけ。動画や原稿そのものは、このリポジトリにはない。

| 見たいもの | 場所 |
|---|---|
| カブロウ・チョッチー・note の仕様 | [`handoff/specs/`](../handoff/specs/) |
| Claude と Codex の依頼と報告（ジャンル別の一覧） | [`handoff/README.md`](../handoff/README.md) |

## 📈 株（J-REIT 利回りランキング）

| 見たいもの | 場所 |
|---|---|
| データ取得・ページ作成・公開ページ | [`jreit/`](../jreit/) → https://air-tomo.github.io/jreit/output/ |

## 動かしてはいけない場所

- `cut/`・`tennis/`・`golf/` : フォルダ名がそのまま公開 URL になっている。アプリのストア情報や紹介ページからもリンクされている
- `apps/`・`golf-swing-app/`・`tests/` : アプリのビルドとテストが、この場所を前提に動いている
- `handoff/` : Claude と Codex の定期タスクが、この場所を読み書きしている

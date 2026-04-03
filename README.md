# AVIAN AUDIO LAB — 鳥類音声前処理ツール

ブラウザ完結型の鳥類調査用音声前処理システムです。
**データの外部送信は一切行いません（すべてブラウザ内メモリで完結）。**

---

## 機能

| 機能 | 実装技術 |
|------|----------|
| WAV/MP3 読み込み（D&D対応） | File API |
| ノイズフィルタ（HPF/LPF）   | Web Audio API — BiquadFilterNode + OfflineAudioContext |
| 無音検出・セグメント自動分割 | Web Audio API — RMS振幅解析（50msウィンドウ） |
| 波形表示                     | WaveSurfer.js v7 |
| スペクトログラム表示         | WaveSurfer.js Spectrogram Plugin |
| PNG/WAV 個別・一括保存       | Canvas API + File Download API |
| COI対応（SharedArrayBuffer） | coi-serviceworker.js |

---

## ファイル構成

```
avian-audio-tool/
├── index.html            # メインHTML
├── style.css             # スタイルシート
├── script.js             # メインスクリプト
├── coi-serviceworker.js  # Cross-Origin Isolation 対応SW
└── README.md
```

---

## GitHub Pages へのデプロイ

```bash
# 1. リポジトリ作成
git init
git add .
git commit -m "initial commit"
git remote add origin https://github.com/YOUR_NAME/avian-audio-lab.git
git push -u origin main

# 2. GitHub Pages 有効化
# Settings → Pages → Source: main branch / (root)
```

> **注意:** GitHub Pages では `Cross-Origin-Embedder-Policy` ヘッダーがデフォルトで付与されないため、`coi-serviceworker.js` が必要です。このファイルは自動登録されます。

---

## パラメータ説明

### ノイズフィルタ

| パラメータ | 推奨値 | 説明 |
|-----------|--------|------|
| ハイパスフィルタ | 1000 Hz | 風音・機械音など低域ノイズを除去 |
| ローパスフィルタ | 12000 Hz | 超高域ノイズを除去 |
| Q値 | 0.7 | カットオフ急峻度（大きいほど急峻） |

### セグメント分割

| パラメータ | 推奨値 | 説明 |
|-----------|--------|------|
| 無音閾値 | -40 dBFS | 小さい値 → 感度高（より微細な音も検出）|
| 最小セグメント長 | 3.0 s | 短すぎるノイズパルスを除外 |
| 最大セグメント長 | 10 s | AI学習用データの長さに合わせて調整 |
| 無音マージン | 0.5 s | 音声前後のパディング |

---

## 推奨ブラウザ

- Google Chrome / Edge（最新版）
- Firefox（最新版）

Safari は Web Audio API の一部機能に制限があるため非推奨です。

---

## ライセンス

MIT License

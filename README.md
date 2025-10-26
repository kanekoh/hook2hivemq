# Cloudflare Worker Webhook → HiveMQ ブリッジ

Cloudflare Workers で外部 Webhook を受け取り、MQTT over WebSocket (WSS) を使って HiveMQ ブローカーへ Publish するためのサンプル実装です。ソースコードはそのまま Git リポジトリで管理し、Cloudflare Workers にデプロイできます。

## 機能概要
- `POST /` のみを受け付ける Webhook エンドポイント。
- HMAC-SHA256 による署名検証（`WEBHOOK_SIGNING_SECRET` 設定時）。
- トピック・QoS・retain の正規化と既定値付与。
- 簡易な IP ベースのレート制御と `Idempotency-Key` の重複拒否。
- MQTT Publish 失敗時の指数バックオフ再試行（最大 3 回既定）。
- ログ出力は JSON 形式で機微情報をマスク。

## ディレクトリ構成
```
.
├─ wrangler.toml
├─ package.json
├─ tsconfig.json
└─ src/
   ├─ index.ts        # Worker エントリポイント
   ├─ mqtt.ts         # 軽量 MQTT over WSS クライアント
   ├─ crypto.ts       # HMAC 署名検証
   ├─ schema.ts       # 受信ペイロードの正規化
   ├─ utils.ts        # ロガー・バックオフ・レート制御
   └─ types.d.ts      # Worker 実行環境の型補助
```

## セットアップ
1. 依存関係のインストール
   ```bash
   npm install
   ```
2. Cloudflare アカウントと Wrangler CLI を準備し、ログインします。
   ```bash
   npx wrangler login
   ```
3. Secrets を登録します（Git には含めません）。
   ```bash
   npx wrangler secret put HIVEMQ_USERNAME
   npx wrangler secret put HIVEMQ_PASSWORD
   # 任意: Webhook 署名がある場合のみ
   npx wrangler secret put WEBHOOK_SIGNING_SECRET
   ```
4. `wrangler.toml` の `HIVEMQ_WS_URL` や `TOPIC_DEFAULT` を用途に合わせて調整してください。

### 利用する環境変数
| 種別 | キー | 説明 | 既定値 |
| ---- | ---- | ---- | ---- |
| VAR  | `HIVEMQ_WS_URL` | 接続先 HiveMQ の WSS エンドポイント | 必須 |
| VAR  | `TOPIC_DEFAULT` | `topic` 未指定時の Publish 先 | `stackchan/events` |
| VAR  | `QOS_DEFAULT` | QoS の既定値（`"0"` or `"1"`） | `"0"` |
| VAR  | `RETAIN_DEFAULT` | retain の既定値（`"true"`/`"false"`） | `"false"` |
| VAR  | `MQTT_RETRY_MAX` | 再試行回数（整数、0 で無効） | `"3"` |
| VAR  | `MQTT_RETRY_BASE_MS` | 再試行の初期待機時間 (ms) | `"250"` |
| SECRET | `HIVEMQ_USERNAME` | HiveMQ ユーザ名 | 必須 |
| SECRET | `HIVEMQ_PASSWORD` | HiveMQ パスワード | 必須 |
| SECRET | `WEBHOOK_SIGNING_SECRET` | HMAC 署名鍵（任意） | 未設定 |

## ローカル開発
```bash
npm run dev
```

ローカルで `wrangler dev` を起動すると、`http://127.0.0.1:8787/` に Webhook エンドポイントが立ち上がります。MQTT 接続先には本番と同じ HiveMQ を指定するか、テスト用ブローカーを利用してください。

## デプロイ
```bash
npm run deploy
```
`wrangler deploy` が `wrangler.toml` の設定を基に Cloudflare Workers へデプロイします。

## 動作確認
署名検証を有効化していない場合の例です。
```bash
curl -X POST "$WORKER_URL/" \
  -H "Content-Type: application/json" \
  -d '{"topic":"stackchan/events","payload":{"msg":"hello"},"qos":1}'
```

レスポンスが `202 Accepted` になり、指定のトピックへ QoS1 で Publish されます。署名検証を有効化している場合は `X-Signature` ヘッダーに HMAC-SHA256 を付与してください。

## 実装メモ
- MQTT クライアントは軽量実装であり、単一 Publish を想定しています。大量送信が必要な場合は MQTT.js などの Edge 対応ライブラリへ差し替えてください。
- `Idempotency-Key` は 5 分間キャッシュし、同値リクエストを `409` で拒否します。失敗時はキャッシュを解除するため、クライアントはキーを再利用して再送可能です。
- レート制限は Cloudflare Workers インスタンスごとのメモリで管理され、厳密な分散ロックではありません。厳格な制御が必要な場合は KV / Durable Objects での集中管理を検討してください。

## ライセンス
MIT (必要に応じて変更してください)。

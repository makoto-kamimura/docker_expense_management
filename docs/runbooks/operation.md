# 運用手順書

RingiWoMerge (稟議をマージ) のローカル起動・運用・トラブルシュート手順を記載する。仕様は [README.md](../../README.md) を参照する。

## システム構成

構成図・サービスとポートの一覧は、仕様書の [17.2 システム構成](../../README.md#172-システム構成) と [17.4 Docker Compose の構成](../../README.md#174-docker-compose-の構成) を参照。

## 1. 起動 / 停止

### 起動 (初回)

```bash
cd platform
cp .env.example .env
docker compose up --build -d
```

主要ポート:

| サービス | URL | 用途 |
|----------|-----|------|
| Nginx | <http://localhost:3100> | 本番想定の統合エンドポイント |
| Web | <http://localhost:3000> | Next.js 直接アクセス (開発用) |
| Backend | <http://localhost:8082> | API 直接アクセス (開発用。コンテナ内は 8080) |
| DB | localhost:5432 | psql / GUI ツールから接続 |

### 起動 (2回目以降)

```bash
cd platform
docker compose up -d
```

### 停止

```bash
cd platform
docker compose down            # コンテナ削除 (データは残る)
docker compose down -v         # ボリュームも含めて全削除
```

## 2. 初期アカウント

起動時に Backend が seed する (パスワードはすべて `password123`)。**本番投入前に必ず無効化または変更すること。**

| グループ | 名前 | メール | 権限 |
|------|------|--------|------|
| デモグループ | パパ | dad@example.com | 申請者 / レビュアー / 管理者 |
| デモグループ | ママ | mom@example.com | 申請者 / レビュアー |
| デモグループ | 子ども | child@example.com | 申請者 |
| 別のグループ | おとなりさん | other@example.com | すべて（グループごとの分離の確認用） |

新規ユーザは Web の登録画面から、グループを新しく作る (管理者になる) か招待コードで参加する。
権限はグループの管理者が Web の設定画面で変更でき、変更は即時に反映される (再ログイン不要)。

## 3. データ確認 / メンテナンス

### DB へ接続

```bash
docker compose exec db psql -U expense -d expense
```

### 主要クエリ

```sql
-- グループごと・状態別の申請件数
SELECT f.name, r.status, COUNT(*) FROM purchase_requests r JOIN families f ON f.id = r.family_id
GROUP BY 1, 2 ORDER BY 1, 2;

-- 月次の購入実額
SELECT DATE_TRUNC('month', purchase_date) AS month, SUM(COALESCE(actual_price, price))
FROM purchase_requests WHERE status = 'purchased' GROUP BY 1 ORDER BY 1;

-- ある申請の操作履歴
SELECT a.created_at, u.name, a.action, a.metadata FROM activities a
LEFT JOIN users u ON u.id = a.user_id WHERE a.request_id = '<id>' ORDER BY a.created_at;
```

### 「AI からヒントをもらう」のプランを変える

回数は人ごとに月で数え、無料プランは月 `AI_POLISH_FREE_PER_MONTH` 回 (既定 10)、有料プランは月 `AI_POLISH_PAID_PER_MONTH` 回 (既定 100)。プランはアプリの中では変えられないので、DB で変える (README 8.9 節)。変えたらすぐ効く (API の再起動は要らない)。

```sql
-- 有料プランにする (戻すときは 'free')
UPDATE users SET ai_plan = 'paid' WHERE email = '<メールアドレス>';

-- 今月の使った回数 (日本時間の 1 日 0 時から。失敗した回は数えない)
SELECT u.email, u.ai_plan, COUNT(r.*) FILTER (WHERE r.status IN ('running', 'done')) AS used
FROM users u LEFT JOIN ai_polish_runs r ON r.user_id = u.id
  AND r.created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')
GROUP BY 1, 2 ORDER BY 3 DESC;
```

### バックアップ (手動)

```bash
docker compose exec -T db pg_dump -U expense expense > backup_$(date +%Y%m%d).sql
```

### リストア

```bash
cat backup_YYYYMMDD.sql | docker compose exec -T db psql -U expense -d expense
```

### アップロードファイルの場所

Backend コンテナ内 `/data/uploads/<request_id>/<uuid>` (旧・経費精算の領収書は `<expense_id>/<uuid>` のまま)。Docker ボリューム `backend_uploads` に永続化される。

```bash
# ホストからアクセス
docker compose exec backend ls -la /data/uploads
```

## 4. ログ

```bash
docker compose logs -f          # 全サービス
docker compose logs -f backend  # API のみ
docker compose logs -f web      # Web のみ
```

ログレベルは `.env` の `RUST_LOG` で調整 (例: `RUST_LOG=debug,sqlx=info`)。

## 5. 環境変数

| 変数 | デフォルト | 説明 |
|------|------------|------|
| `POSTGRES_USER` | `expense` | DB ユーザ |
| `POSTGRES_PASSWORD` | `expense` | DB パスワード |
| `POSTGRES_DB` | `expense` | DB 名 |
| `JWT_SECRET` | (要置換) | JWT 署名鍵。**本番では 32 文字以上のランダム値に必ず変更すること。** |
| `API_URL` | `http://backend:8080` | Web → Backend の内部通信先 |
| `RUST_LOG` | `info,sqlx=warn` | Rust ログレベル |
| `VAPID_PRIVATE_KEY` | (なし) | Web Push の VAPID 秘密鍵 (P-256 の秘密鍵 32 バイトを base64url)。未指定なら API が初回起動時に作り、DB の `server_keys` に保存して使い続ける |
| `ANTHROPIC_API_KEY` | (なし) | 下書きの「AI からヒントをもらう」に使う Claude の API キー。なければボタンを出さない |
| `AI_POLISH_FREE_PER_MONTH` | `10` | 「AI からヒントをもらう」の無料プランの月の回数 (人ごと) |
| `AI_POLISH_PAID_PER_MONTH` | `100` | 「AI からヒントをもらう」の有料プランの月の回数 (人ごと) |
| `AI_POLISH_TOTAL_PER_DAY` | `30` | 「AI からヒントをもらう」のサーバー全体の 1 日の回数 (日本時間。失敗した回も数える) |
| `OPENAI_API_KEY` | (なし) | 話し合いの録音の文字起こしに使う OpenAI の API キー。なければ「録音」のボタンは押せない |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` | 文字起こしのモデル |
| `TRANSCRIBE_PER_MONTH` | `10` | 文字起こしの 1 人の月の回数 (うまくいった回だけ数える) |
| `TRANSCRIBE_TOTAL_PER_DAY` | `10` | 文字起こしのサーバー全体の 1 日の回数 (日本時間。失敗した回も数える) |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | VAPID の連絡先 (`mailto:` か `https:`)。プッシュサービスが送信元に連絡するときに使う。本番では運用者の連絡先にする |

## 6. デプロイ (本番想定)

1. `.env` を本番値に置き換え (`JWT_SECRET`, `POSTGRES_PASSWORD` は必ず変更)。
2. `platform/nginx/nginx.conf` に TLS 設定 / `server_name` を追加。
3. CDN/L4LB の背後で Nginx の 80/443 を公開。
4. `docker compose pull && docker compose up -d --build` でローリング更新。
5. 領収書ストレージは将来 MinIO/S3 に切り替え予定。

## 7. トラブルシュート

### 起動直後に Backend が DB へ繋がらない

DB が初期化中の場合がある。`db` の healthcheck が完了するまで Backend は待機する設定だが、`docker compose logs db` で `database system is ready to accept connections` を確認すること。

### ログインしても 401 が返る

- seed が走っていない可能性。`docker compose logs backend | grep seed` で確認。
- `JWT_SECRET` を変更した場合、既存の Cookie 内のトークンは無効になるためログアウト→再ログインを行う。

### 添付ファイルや申請が 404 になる

申請と添付は同じグループのメンバーにしか見えない。下書き (Draft) は申請者本人にしか見えない。

### Web から API に届かない (ブラウザの fetch でエラー)

Web のサーバサイドからは Docker DNS で `http://backend:8080` を解決している。ブラウザから直接叩く場合は `http://localhost:8082` または Nginx 経由 `http://localhost:3100/api/...` を使用。

### Mobile から API に届かない

接続先は `EXPO_PUBLIC_API_BASE_URL` → Metro のホストの 8080 番 → `app.json` の `expo.extra.apiUrl` の順に決まる。ローカルの Compose は API を 127.0.0.1:8082 にだけ公開しているので、環境変数か `app.json` で指定する。

- iOS Simulator: `EXPO_PUBLIC_API_BASE_URL=http://localhost:8082 npx expo start`。
- Android Emulator: `http://10.0.2.2:8082` を指定。
- 実機: 端末から届く URL が必要 (Compose の API は 127.0.0.1 のみ公開なので、ポートの公開範囲を変えるか、公開デモの `https://expense.makoto-kamimura.com/api` を使う)。

### Mobile の実機ビルドで署名に失敗する

`app.json` の bundle id / package は仮の値 (`com.example.expense`) で、署名に使えない。`app/mobile/.env` (git 管理外) の `APP_BUNDLE_ID` に自分のリバースドメインを設定する ([app.config.ts](../../app/mobile/app.config.ts) が上書きする)。設定を変えたら `npx expo prebuild --platform ios --clean` で `ios/` を作り直す。

### Web Push の通知が届かない

- 通知の画面 (`/notifications`) の「この端末への通知」に理由が出る。https (または `localhost`) で開いているか、ブラウザでこのサイトの通知が許可されているかを確認する。iPhone・iPad はホーム画面に追加したアプリから開く必要がある。
- `docker compose logs backend | grep "web push"` で送信のエラーを確認する。起動時に `web push is disabled` が出ていれば、`VAPID_PRIVATE_KEY` が読めていない。
- VAPID の鍵を変えると (`VAPID_PRIVATE_KEY` の変更や `server_keys` の削除)、それまでの購読はすべて届かなくなる。各端末で「通知を止める」→「この端末で通知を受け取る」をやり直す。
- 購読の一覧: `SELECT u.email, s.endpoint, s.created_at FROM push_subscriptions s JOIN users u ON u.id = s.user_id;`

### マイグレーション (スキーマ変更) を行いたい

スキーマは `app/backend/src/migrate.rs` に冪等な SQL (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` など) で書き、
API 起動時に毎回適用される。旧・経費精算の DB は起動時に一度だけ購入申請へ変換され、旧テーブルは `legacy_*` として残る。
不要になったら手動で削除してよい:

```sql
DROP TABLE legacy_receipts, legacy_expense_items, legacy_expense_approvers, legacy_expenses, legacy_tenants;
```

## 8. ヘルスチェック

```bash
curl -s http://localhost:8082/health       # Backend
curl -s http://localhost:3000              # Web (HTMLが返ればOK)
curl -s http://localhost:3100/api/health   # Nginx 経由
```

## 9. 緊急時の対応

- **DB データ破損疑い**: 直近の `pg_dump` バックアップからリストア。
- **トークン漏洩**: `JWT_SECRET` を再生成し、全コンテナ再起動。既存セッションは全て無効化される。
- **不正アクセス**: 該当ユーザを `UPDATE users SET password_hash='!' WHERE email=...;` で即時ロック。

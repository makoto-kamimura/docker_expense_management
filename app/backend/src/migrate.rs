use sqlx::{Executor, PgPool};
use uuid::Uuid;

use crate::handlers::{chores, labels, request_types};

/// RingiWoMerge のスキーマ。すべて冪等に書き、API 起動のたびに流す。
/// (platform/db/init.sql は拡張の有効化のみ。スキーマの正はこのファイル)
const SCHEMA_SQL: &str = r#"
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
    -- under_review と changes_needed は使っていない (submitted にまとめた。run() で移す)
    CREATE TYPE request_status AS ENUM (
        'draft', 'submitted', 'under_review', 'changes_needed',
        'approved', 'merged', 'purchased', 'closed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE request_category AS ENUM ('home', 'electronics', 'hobby', 'travel', 'education', 'other', 'leisure', 'dining');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- 既存 DB 向け (未使用のうちに追加するだけなのでトランザクション内でも安全)
ALTER TYPE request_category ADD VALUE IF NOT EXISTS 'leisure';
ALTER TYPE request_category ADD VALUE IF NOT EXISTS 'dining';
-- 稟議の種類: purchase = 買いたいもの / outing = 行きたいところ
DO $$ BEGIN
    CREATE TYPE request_kind AS ENUM ('purchase', 'outing', 'activity');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- activity = やりたいこと (習い事・体験など)
ALTER TYPE request_kind ADD VALUE IF NOT EXISTS 'activity';
DO $$ BEGIN
    -- changes_requested は使っていない (再確認の依頼をなくした。run() で pending に戻す)
    CREATE TYPE reviewer_decision AS ENUM ('pending', 'approved', 'changes_requested', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE attachment_kind AS ENUM ('evidence', 'receipt');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $f$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$f$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS families (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT NOT NULL,
    invite_code  TEXT NOT NULL UNIQUE,
    currency     TEXT NOT NULL DEFAULT 'JPY',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url   TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarded_at TIMESTAMPTZ;
-- 「SSO だけでログインする」(本人が設定画面で選ぶ。SSO の連携を解除すると FALSE に戻す)
ALTER TABLE users ADD COLUMN IF NOT EXISTS sso_only BOOLEAN NOT NULL DEFAULT FALSE;

-- 1 ユーザーは 1 家族に所属する (将来の複数所属に備えて中間テーブルにしている)
CREATE TABLE IF NOT EXISTS family_members (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id   UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    can_request BOOLEAN NOT NULL DEFAULT TRUE,
    can_review  BOOLEAN NOT NULL DEFAULT TRUE,
    is_admin    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_family_members_family ON family_members(family_id);

CREATE TABLE IF NOT EXISTS purchase_requests (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id         UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    requester_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title             TEXT NOT NULL,
    reason            TEXT NOT NULL DEFAULT '',
    price             BIGINT NOT NULL CHECK (price >= 0),
    currency          TEXT NOT NULL DEFAULT 'JPY',
    seller            TEXT NOT NULL DEFAULT '',
    product_name      TEXT,
    product_url       TEXT,
    category          request_category NOT NULL DEFAULT 'other',
    planned_date      DATE,
    notes             TEXT,
    status            request_status NOT NULL DEFAULT 'draft',
    submitted_at      TIMESTAMPTZ,
    approved_at       TIMESTAMPTZ,
    merged_at         TIMESTAMPTZ,
    merged_by         UUID REFERENCES users(id) ON DELETE SET NULL,
    purchased_at      TIMESTAMPTZ,
    purchase_date     DATE,
    actual_price      BIGINT CHECK (actual_price >= 0),
    order_number      TEXT,
    final_product_url TEXT,
    closed_at         TIMESTAMPTZ,
    close_reason      TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- お出かけの稟議では product_name = 行き先、planned_date = 行く日、end_date = 帰る日、seller = 予約先として使う
ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS kind     request_kind NOT NULL DEFAULT 'purchase';
ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS end_date DATE;
-- 分岐元の稟議 (「この稟議の後でやりたいこと」などを派生させたとき)
ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES purchase_requests(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_requests_parent ON purchase_requests(parent_id);
-- 承認したらしてほしいこと (申請者からレビュアーへのお願い。Markdown)。済んでいなければ申請者が再オープンできる
ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS approval_tasks TEXT;
-- 担当者 (マージされたあとに動く人。GitHub の Assignees)。NULL なら申請者が動く
ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS assignee_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_requests_assignee  ON purchase_requests(assignee_id);
CREATE INDEX IF NOT EXISTS idx_requests_family    ON purchase_requests(family_id);
CREATE INDEX IF NOT EXISTS idx_requests_requester ON purchase_requests(requester_id);
CREATE INDEX IF NOT EXISTS idx_requests_status    ON purchase_requests(status);

CREATE TABLE IF NOT EXISTS request_reviewers (
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    decision   reviewer_decision NOT NULL DEFAULT 'pending',
    decided_at TIMESTAMPTZ,
    PRIMARY KEY (request_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_request_reviewers_user ON request_reviewers(user_id);

CREATE TABLE IF NOT EXISTS alternative_products (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    position   INT NOT NULL,
    name       TEXT NOT NULL,
    price      BIGINT CHECK (price >= 0),
    url        TEXT,
    notes      TEXT
);
CREATE INDEX IF NOT EXISTS idx_alternatives_request ON alternative_products(request_id);

CREATE TABLE IF NOT EXISTS attachments (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id   UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    kind         attachment_kind NOT NULL DEFAULT 'evidence',
    file_name    TEXT NOT NULL,
    content_type TEXT NOT NULL,
    byte_size    BIGINT NOT NULL,
    storage_key  TEXT NOT NULL,
    uploaded_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_attachments_request ON attachments(request_id);

CREATE TABLE IF NOT EXISTS comments (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    body       TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comments_request ON comments(request_id);

-- 返事のお願い (コメントで相手にボールを渡す機能) はなくした。表は消す (README D36)
DROP TABLE IF EXISTS reply_requests;

-- 誰が・いつ・何をしたか (Activity 欄)
CREATE TABLE IF NOT EXISTS activities (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    action     TEXT NOT NULL,
    metadata   JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_activities_request ON activities(request_id);

-- リンク先ページのプレビュー (OGP / JSON-LD の画像とタイトル) のキャッシュ。URL ごとに 1 行
CREATE TABLE IF NOT EXISTS link_previews (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    url        TEXT NOT NULL UNIQUE,
    status     TEXT NOT NULL,           -- ok / failed
    title      TEXT,
    site_name  TEXT,
    image_key  TEXT,                    -- UPLOAD_DIR 配下の保存先
    image_type TEXT,
    error      TEXT,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 家事 (掃除・洗濯など) と、その日にやったことの記録 (コミット)。1 つの家事は 1 人 1 日 1 回
CREATE TABLE IF NOT EXISTS chores (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id  UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    icon       TEXT NOT NULL DEFAULT '🏠',
    position   INT NOT NULL DEFAULT 0,
    archived   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chores_family ON chores(family_id);
-- 家事の説明。追加前からある行は NULL になり、起動時に初期の説明 (なければ空文字) で埋める
ALTER TABLE chores ADD COLUMN IF NOT EXISTS description TEXT;
-- 所要時間 (分) と推奨頻度 (期間 day / week / month あたり何回)。どちらも未入力は NULL
ALTER TABLE chores ADD COLUMN IF NOT EXISTS duration_minutes INT CHECK (duration_minutes BETWEEN 1 AND 1440);
ALTER TABLE chores ADD COLUMN IF NOT EXISTS frequency_period TEXT CHECK (frequency_period IN ('day', 'week', 'month'));
ALTER TABLE chores ADD COLUMN IF NOT EXISTS frequency_times  INT CHECK (frequency_times BETWEEN 1 AND 31);
-- 洗濯のアイコンを 👕 から 🧺 に選び直した。初期の家事と、名前から選んだ 👕 のままの家事だけを変える
UPDATE chores SET icon = '🧺' WHERE icon = '👕' AND name LIKE '%洗濯%';

CREATE TABLE IF NOT EXISTS chore_commits (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chore_id     UUID NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    committed_on DATE NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (chore_id, user_id, committed_on)
);
CREATE INDEX IF NOT EXISTS idx_chore_commits_user ON chore_commits(user_id, committed_on);

-- プッシュ = 家事をすべてクリアしたことの確定。トロフィーとして残り、取り消せない。
-- scope ごと (all = 今日すべて / day = 毎日の家事 / week = 週の家事 / month = 月の家事) に、期間 1 回まで
CREATE TABLE IF NOT EXISTS chore_pushes (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id   UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pushed_on   DATE NOT NULL,
    -- プッシュした時点の家事の数 (後で家事が増えても、その日に何件やったかがわかるように)
    chore_count INT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chore_pushes_family ON chore_pushes(family_id);
-- 既存 DB 向け: 以前は「今日すべて」だけで 1 人 1 日 1 回だった
ALTER TABLE chore_pushes ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'all';
-- 対象の期間の初日 (all / day = その日、week = 日曜、month = 1 日)
ALTER TABLE chore_pushes ADD COLUMN IF NOT EXISTS period_start DATE;
UPDATE chore_pushes SET period_start = pushed_on WHERE period_start IS NULL;
ALTER TABLE chore_pushes ALTER COLUMN period_start SET NOT NULL;
ALTER TABLE chore_pushes DROP CONSTRAINT IF EXISTS chore_pushes_user_id_pushed_on_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_chore_pushes_period ON chore_pushes(user_id, scope, period_start);

-- 家事の見本画像 (きれいな状態 = 保つべき状態)。実体は UPLOAD_DIR/chores/<chore_id>/ に置く
CREATE TABLE IF NOT EXISTS chore_images (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    chore_id     UUID NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
    file_name    TEXT NOT NULL,
    content_type TEXT NOT NULL,
    byte_size    BIGINT NOT NULL,
    storage_key  TEXT NOT NULL,
    caption      TEXT NOT NULL DEFAULT '',
    position     INT NOT NULL DEFAULT 0,
    uploaded_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chore_images_chore ON chore_images(chore_id);

-- ラベル (家族ごと。稟議に複数付けられる)。初期ラベルは families.labels_seeded で一度だけ入れる
ALTER TABLE families ADD COLUMN IF NOT EXISTS labels_seeded BOOLEAN NOT NULL DEFAULT FALSE;
-- カテゴリ (purchase_requests.category) をラベルに移したか。以後カテゴリの列は使わず、ラベルで分類する
ALTER TABLE families ADD COLUMN IF NOT EXISTS category_labels_migrated BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS labels (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id   UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    color       TEXT NOT NULL DEFAULT '#8250df',
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_labels_family_name ON labels(family_id, lower(name));
CREATE TABLE IF NOT EXISTS request_labels (
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    label_id   UUID NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (request_id, label_id)
);
CREATE INDEX IF NOT EXISTS idx_request_labels_label ON request_labels(label_id);
-- 以前のカテゴリから作った分野のラベルは、稟議の種類 (買う / 行く / する) と重なるのでなくした (README D42)。
-- 名前・色・説明 (空) が作ったときのままのラベルだけを消す (稟議からも外れる。変更履歴には名前で残る)。
-- 管理者が名前・色・説明を変えたラベルは残す。何度流しても同じ結果になる
DELETE FROM labels l
 USING (VALUES
      ('生活・日用品', '#0e8a16'),
      ('機器・ガジェット', '#1d76db'),
      ('趣味・娯楽', '#a2eeef'),
      ('旅行・移動', '#fbca04'),
      ('学び・教育', '#5319e7'),
      ('レジャー', '#c2e0c6'),
      ('飲食', '#d93f0b')
  ) AS v(name, color)
 WHERE l.name = v.name AND lower(l.color) = v.color AND l.description = '';

-- 稟議の種類 (グループごと)。base は入力項目や完了の表現を決める型 (買う型 / 行く型 / する型)。
-- 初期の種類は families.types_seeded で一度だけ入れる
ALTER TABLE families ADD COLUMN IF NOT EXISTS types_seeded BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS request_types (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    family_id  UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    icon       TEXT NOT NULL DEFAULT '',
    base       request_kind NOT NULL,
    position   INT NOT NULL DEFAULT 0,
    hidden     BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_types_family_name ON request_types(family_id, lower(name));
ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS type_id UUID REFERENCES request_types(id);
CREATE INDEX IF NOT EXISTS idx_requests_type ON purchase_requests(type_id);

-- 初期の種類を「欲しいもの / 行きたいところ / やりたいこと」に改名し、アイコンも選び直した。
-- 名前は、古い初期の名前のままの種類だけを変える (同じグループに新しい名前の種類がすでにあれば変えない)。
-- アイコンは、新しい初期の名前で、アイコンが古い初期値のままの種類だけを変える (管理者が選び直したものは変えない)。
-- 何度流しても同じ結果になる。型は後から足した値があるので、文字列で比べる
UPDATE request_types t SET name = v.new_name
  FROM (VALUES
      ('purchase', '購入', '欲しいもの'),
      ('outing', '外出・イベント', '行きたいところ'),
      ('activity', '提案', 'やりたいこと')
  ) AS v(base, old_name, new_name)
 WHERE t.base::text = v.base AND t.name = v.old_name
   AND NOT EXISTS (SELECT 1 FROM request_types o WHERE o.family_id = t.family_id AND lower(o.name) = lower(v.new_name));
UPDATE request_types t SET icon = v.new_icon
  FROM (VALUES
      ('purchase', '欲しいもの', '🛍', '🎁'),
      ('outing', '行きたいところ', '📍', '🗺️'),
      ('activity', 'やりたいこと', '✨', '🎯')
  ) AS v(base, name, old_icon, new_icon)
 WHERE t.base::text = v.base AND t.name = v.name AND t.icon = v.old_icon;
-- 初期の種類を「買う / 行く / する」に改名した (README D41)。上と同じく、前の初期の名前のままの種類だけを変える。
-- 種類のアイコン (絵文字) は画面で使わなくなったので空にする。何度流しても同じ結果になる
UPDATE request_types t SET name = v.new_name
  FROM (VALUES
      ('purchase', '欲しいもの', '買う'),
      ('outing', '行きたいところ', '行く'),
      ('activity', 'やりたいこと', 'する')
  ) AS v(base, old_name, new_name)
 WHERE t.base::text = v.base AND t.name = v.old_name
   AND NOT EXISTS (SELECT 1 FROM request_types o WHERE o.family_id = t.family_id AND lower(o.name) = lower(v.new_name));
UPDATE request_types SET icon = '' WHERE icon <> '';
ALTER TABLE request_types ALTER COLUMN icon SET DEFAULT '';

-- 初期ラベルを、グループの種類を問わない名前に変えた。名前と説明が以前の初期値のままのラベルだけを置き換える
-- (同じグループに新しい名前のラベルがすでにあれば変えない。何度流しても同じ結果になる)
UPDATE labels l SET name = v.new_name, description = v.new_desc
  FROM (VALUES
      ('誕生日・記念日', 'プレゼントやお祝い', '記念日・イベント', 'お祝いや行事に関係するもの'),
      ('セール待ち', '安くなったら買いたい', 'タイミング待ち', 'セールや時期を待って決めたい'),
      ('家・生活', '', '生活・日用品', ''),
      ('家電・ガジェット', '', '機器・ガジェット', ''),
      ('趣味', '', '趣味・娯楽', ''),
      ('旅行', '', '旅行・移動', ''),
      ('教育', '', '学び・教育', ''),
      ('外食', '', '飲食', '')
  ) AS v(old_name, old_desc, new_name, new_desc)
 WHERE l.name = v.old_name AND l.description = v.old_desc
   AND NOT EXISTS (SELECT 1 FROM labels o WHERE o.family_id = l.family_id AND lower(o.name) = lower(v.new_name));

-- 通知 (稟議のボールが来たことを知らせる)。アプリ内の一覧に出し、購読している端末には Web Push でも送る
CREATE TABLE IF NOT EXISTS notifications (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
    kind       TEXT NOT NULL,           -- review_requested / revised / reopened / approved / rejected / merged / assigned / purchased (以前の resubmitted / changes_requested も残る)
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
-- 返事のお願いをなくす前の通知 (README D36)
DELETE FROM notifications WHERE kind IN ('reply_requested', 'replied');
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id, request_id) WHERE read_at IS NULL;

-- Web Push の購読先 (ブラウザごと)。endpoint はプッシュサービスの URL で、端末ごとに一意
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- サーバーが作って保存する鍵 (VAPID_PRIVATE_KEY を指定しないときの Web Push の鍵など)
CREATE TABLE IF NOT EXISTS server_keys (
    name       TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- SSO (OpenID Connect) の連携。利用者の特定には認証サーバーの不変の ID (sub) だけを使い、メールアドレスは表示用
CREATE TABLE IF NOT EXISTS user_identities (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider      TEXT NOT NULL,
    subject       TEXT NOT NULL,
    email         TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ,
    UNIQUE (provider, subject),
    UNIQUE (user_id, provider)
);

-- SSO の途中の状態。どのトークンもハッシュで持ち、1 回使ったら消す
--   連携: intent (ログイン中に発行) → state (認証サーバーへ) → result (アプリへ) の順に進む
--   ログイン: state → result
CREATE TABLE IF NOT EXISTS oauth_flows (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mode             TEXT NOT NULL CHECK (mode IN ('login', 'link')),
    user_id          UUID REFERENCES users(id) ON DELETE CASCADE,
    intent_hash      TEXT UNIQUE,
    state_hash       TEXT UNIQUE,
    nonce            TEXT,
    server_verifier  TEXT,
    client_challenge TEXT,
    return_to        TEXT,
    result_hash      TEXT UNIQUE,
    result_subject   TEXT,
    result_email     TEXT,
    expires_at       TIMESTAMPTZ NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_flows_expires_idx ON oauth_flows (expires_at);

-- MCP サーバー (AI アシスタントから、利用者本人の権限で使う窓口。README の 6.3 節・19.8 節)
-- AI からの利用 (off / read / read_write)。本人だけが変えられる
ALTER TABLE users ADD COLUMN IF NOT EXISTS mcp_access TEXT NOT NULL DEFAULT 'off'
    CHECK (mcp_access IN ('off', 'read', 'read_write'));
-- AI 連携トークン。平文は作ったときに 1 回だけ返し、SHA-256 だけを持つ
CREATE TABLE IF NOT EXISTS mcp_tokens (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    token_hash   BYTEA NOT NULL UNIQUE,
    permission   TEXT NOT NULL CHECK (permission IN ('read', 'read_write')),
    expires_at   TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(user_id);
-- tools/call の記録。引数と結果の本文は残さない。90 日で消す
CREATE TABLE IF NOT EXISTS mcp_call_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    principal_kind  TEXT NOT NULL CHECK (principal_kind IN ('token', 'oauth')),
    token_id        UUID,
    oauth_client_id TEXT,
    tool            TEXT NOT NULL,
    ok              BOOLEAN NOT NULL,
    error_code      TEXT,
    target_ids      JSONB,
    duration_ms     INT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mcp_call_logs_user ON mcp_call_logs(user_id, created_at);
-- 書くツールのべき等のキー。24 時間で消す
CREATE TABLE IF NOT EXISTS mcp_idempotency_keys (
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool       TEXT NOT NULL,
    request_id UUID NOT NULL,
    result     JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, tool, request_id)
);
CREATE INDEX IF NOT EXISTS idx_mcp_idempotency_keys_created ON mcp_idempotency_keys(created_at);
-- AI アシスタント (MCP) から書いたコメント・家事のコミットの印 ('mcp'。画面から書いたものは NULL)
ALTER TABLE comments      ADD COLUMN IF NOT EXISTS via TEXT;
ALTER TABLE chore_commits ADD COLUMN IF NOT EXISTS via TEXT;

-- 下書きの「AI からヒントをもらう」(README 8.9 節・19.9 節)
-- プラン (free / paid)。月の回数の上限が変わる。運用者が DB で変える (docs/runbooks/ai-plan.md)
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_plan TEXT NOT NULL DEFAULT 'free'
    CHECK (ai_plan IN ('free', 'paid'));
-- 実行の記録 (ID はジョブの ID)。押したときに running で入れ、成功で done、失敗で failed にする。
-- 月の回数は running と done を数える (失敗した回は数えない)。稟議の内容は残さない
CREATE TABLE IF NOT EXISTS ai_polish_runs (
    id            UUID PRIMARY KEY,
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
    seconds       INT,
    searches      INT,
    input_tokens  INT,
    output_tokens INT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_ai_polish_runs_user ON ai_polish_runs(user_id, created_at);
-- 起動したときに残っている running は、前のプロセスで止まったもの。失敗にして回数から外す
UPDATE ai_polish_runs SET status = 'failed', finished_at = now() WHERE status = 'running';

-- 「AI からヒントをもらう」の案 (ID は実行の ID)。申請者がレビューを依頼するまで残し、依頼したら消す。
-- 押したときに result が NULL の行を入れ、できあがったら埋める (失敗したら消す)。
-- まだ保存していない稟議で作った案は request_id が NULL で、下書きを保存したときに結び付ける
CREATE TABLE IF NOT EXISTS ai_proposals (
    id         UUID PRIMARY KEY,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id UUID REFERENCES purchase_requests(id) ON DELETE CASCADE,
    result     JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_proposals_request ON ai_proposals(request_id);
CREATE INDEX IF NOT EXISTS idx_ai_proposals_user ON ai_proposals(user_id);
-- 途中で止まったものと、下書きに結び付かないまま 1 日たったものを消す
DELETE FROM ai_proposals WHERE result IS NULL OR (request_id IS NULL AND created_at < now() - interval '1 day');

-- 録音の文字起こし (README 12.1 節・19.10 節)。comments.via の 'voice' は、録音から残したコメント
-- 実行の記録。月と日の回数を数える。会話の内容は入れない
CREATE TABLE IF NOT EXISTS transcript_runs (
    id          UUID PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status      TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
    seconds     INT NOT NULL,
    bytes       INT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_transcript_runs_user ON transcript_runs(user_id, created_at);
-- コメントに残す前の文字起こし (ID は実行の ID)。録音した本人だけが読める。コメントに残すか、捨てたら消す。
-- 音声は持たない。error は画面に出す文
CREATE TABLE IF NOT EXISTS transcripts (
    id         UUID PRIMARY KEY REFERENCES transcript_runs(id) ON DELETE CASCADE,
    request_id UUID NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    body       TEXT,
    error      TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_transcripts_request ON transcripts(request_id);
-- 起動したときに残っている running は、前のプロセスで止まったもの。失敗にして、画面にもそう出す
UPDATE transcripts SET error = '途中で止まりました。もう一度録音してください'
 WHERE id IN (SELECT id FROM transcript_runs WHERE status = 'running');
UPDATE transcript_runs SET status = 'failed', finished_at = now() WHERE status = 'running';

CREATE OR REPLACE TRIGGER trg_families_updated_at BEFORE UPDATE ON families
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_requests_updated_at BEFORE UPDATE ON purchase_requests
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_comments_updated_at BEFORE UPDATE ON comments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 稟議が変わったことを、開いている画面へ知らせる (API が LISTEN し、SSE で送る。README 9.3 節)。
-- 引数は稟議の ID の列名。同じトランザクションの同じ稟議の知らせは、PostgreSQL が 1 つにまとめる
CREATE OR REPLACE FUNCTION notify_request_changed() RETURNS trigger AS $$
DECLARE
    rec jsonb;
BEGIN
    IF TG_OP = 'DELETE' THEN rec := to_jsonb(OLD); ELSE rec := to_jsonb(NEW); END IF;
    PERFORM pg_notify('request_changed', rec ->> TG_ARGV[0]);
    RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER trg_requests_changed AFTER INSERT OR UPDATE OR DELETE ON purchase_requests
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('id');
CREATE OR REPLACE TRIGGER trg_comments_changed AFTER INSERT OR UPDATE OR DELETE ON comments
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('request_id');
CREATE OR REPLACE TRIGGER trg_activities_changed AFTER INSERT OR UPDATE OR DELETE ON activities
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('request_id');
CREATE OR REPLACE TRIGGER trg_reviewers_changed AFTER INSERT OR UPDATE OR DELETE ON request_reviewers
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('request_id');
CREATE OR REPLACE TRIGGER trg_alternatives_changed AFTER INSERT OR UPDATE OR DELETE ON alternative_products
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('request_id');
CREATE OR REPLACE TRIGGER trg_attachments_changed AFTER INSERT OR UPDATE OR DELETE ON attachments
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('request_id');
CREATE OR REPLACE TRIGGER trg_request_labels_changed AFTER INSERT OR UPDATE OR DELETE ON request_labels
    FOR EACH ROW EXECUTE FUNCTION notify_request_changed('request_id');
"#;

/// 旧・経費精算アプリの DB を、テナント導入後の形にそろえる。
/// (テナント導入前のままの DB もあるため、変換の前段として流す)
const LEGACY_TENANT_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS tenants (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT NOT NULL,
    invite_code  TEXT NOT NULL UNIQUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users    ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
DO $$
DECLARE t UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM users WHERE tenant_id IS NULL)
       OR EXISTS (SELECT 1 FROM expenses WHERE tenant_id IS NULL) THEN
        SELECT id INTO t FROM tenants ORDER BY created_at LIMIT 1;
        IF t IS NULL THEN
            INSERT INTO tenants (name, invite_code)
            VALUES ('デモグループ', upper(encode(gen_random_bytes(5), 'hex')))
            RETURNING id INTO t;
        END IF;
        UPDATE users SET tenant_id = t WHERE tenant_id IS NULL;
        UPDATE expenses e SET tenant_id = u.tenant_id
          FROM users u WHERE u.id = e.user_id AND e.tenant_id IS NULL;
    END IF;
END $$;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS purpose TEXT;
CREATE TABLE IF NOT EXISTS expense_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    expense_id UUID NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    position INT NOT NULL, name TEXT NOT NULL, quantity INT NOT NULL,
    unit_price_jpy BIGINT NOT NULL, url TEXT, vendor TEXT
);
CREATE TABLE IF NOT EXISTS expense_approvers (
    expense_id  UUID NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    approver_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (expense_id, approver_id)
);
INSERT INTO expense_approvers (expense_id, approver_id)
SELECT e.id, u.id
  FROM expenses e
  JOIN users u ON u.tenant_id = e.tenant_id AND u.role IN ('approver', 'admin') AND u.id <> e.user_id
 WHERE e.status <> 'draft'
   AND NOT EXISTS (SELECT 1 FROM expense_approvers a WHERE a.expense_id = e.id)
ON CONFLICT DO NOTHING;
"#;

/// 経費精算のデータを RingiWoMerge の購入申請へ移し、旧テーブルは legacy_* に退避する。
const LEGACY_CONVERT_SQL: &str = r#"
INSERT INTO families (id, name, invite_code, created_at)
SELECT id, name, invite_code, created_at FROM tenants
ON CONFLICT DO NOTHING;

-- 旧ロール: employee = 申請のみ / approver = 申請+レビュー / admin = すべて
INSERT INTO family_members (family_id, user_id, can_request, can_review, is_admin)
SELECT tenant_id, id, TRUE, role IN ('approver', 'admin'), role = 'admin' FROM users
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO purchase_requests (
    id, family_id, requester_id, title, reason, price, seller, product_url, category,
    planned_date, notes, status, submitted_at, approved_at, closed_at, close_reason,
    created_at, updated_at)
SELECT e.id, e.tenant_id, e.user_id, e.title,
       COALESCE(e.purpose, e.description, ''),
       e.amount_jpy,
       COALESCE((SELECT i.vendor FROM expense_items i WHERE i.expense_id = e.id ORDER BY i.position LIMIT 1), ''),
       (SELECT i.url FROM expense_items i WHERE i.expense_id = e.id ORDER BY i.position LIMIT 1),
       (CASE e.category::text
            WHEN 'supplies' THEN 'home'
            WHEN 'communication' THEN 'electronics'
            WHEN 'travel' THEN 'travel'
            WHEN 'accommodation' THEN 'travel'
            ELSE 'other' END)::request_category,
       e.incurred_on, e.description,
       (CASE e.status::text
            WHEN 'draft' THEN 'draft'
            WHEN 'submitted' THEN 'submitted'
            WHEN 'approved' THEN 'approved'
            ELSE 'closed' END)::request_status,
       e.submitted_at,
       CASE WHEN e.status::text = 'approved' THEN e.decided_at END,
       CASE WHEN e.status::text = 'rejected' THEN e.decided_at END,
       CASE WHEN e.status::text = 'rejected' THEN 'rejected' END,
       e.created_at, e.updated_at
  FROM expenses e
ON CONFLICT (id) DO NOTHING;

INSERT INTO request_reviewers (request_id, user_id, decision, decided_at)
SELECT a.expense_id, a.approver_id,
       (CASE WHEN e.decided_by = a.approver_id AND e.status::text = 'approved' THEN 'approved'
             WHEN e.decided_by = a.approver_id AND e.status::text = 'rejected' THEN 'rejected'
             ELSE 'pending' END)::reviewer_decision,
       CASE WHEN e.decided_by = a.approver_id THEN e.decided_at END
  FROM expense_approvers a JOIN expenses e ON e.id = a.expense_id
ON CONFLICT DO NOTHING;

INSERT INTO attachments (id, request_id, kind, file_name, content_type, byte_size, storage_key, uploaded_by, created_at)
SELECT r.id, r.expense_id, 'evidence', r.file_name, r.content_type, r.byte_size, r.storage_key, e.user_id, r.uploaded_at
  FROM receipts r JOIN expenses e ON e.id = r.expense_id
ON CONFLICT (id) DO NOTHING;

INSERT INTO activities (request_id, user_id, action, created_at)
SELECT id, user_id, 'created', created_at FROM expenses;

INSERT INTO comments (request_id, user_id, body, created_at)
SELECT id, decided_by, decision_note, decided_at FROM expenses
 WHERE decision_note IS NOT NULL AND decided_by IS NOT NULL;

ALTER TABLE receipts          RENAME TO legacy_receipts;
ALTER TABLE expense_items     RENAME TO legacy_expense_items;
ALTER TABLE expense_approvers RENAME TO legacy_expense_approvers;
ALTER TABLE expenses          RENAME TO legacy_expenses;
ALTER TABLE tenants           RENAME TO legacy_tenants;
ALTER TABLE users DROP COLUMN IF EXISTS tenant_id;
ALTER TABLE users DROP COLUMN IF EXISTS role;
"#;

pub async fn run(db: &PgPool) -> anyhow::Result<()> {
    // 引数なしの &str は simple query で送られるので複数文をまとめて実行できる
    db.execute(SCHEMA_SQL).await?;

    let (legacy,): (bool,) = sqlx::query_as("SELECT to_regclass('public.expenses') IS NOT NULL")
        .fetch_one(db)
        .await?;
    if legacy {
        tracing::info!("migrating legacy expense data to purchase requests");
        let mut tx = db.begin().await?;
        (&mut *tx).execute(LEGACY_TENANT_SQL).await?;
        (&mut *tx).execute(LEGACY_CONVERT_SQL).await?;
        tx.commit().await?;
    }

    // 「レビュー中」と「再確認の依頼」をなくし、「申請/確認」(submitted) にまとめた。
    // 再確認を依頼していたレビュアーには、もう一度判定してもらう。一度移せば対象の行はなくなる
    db.execute(
        "UPDATE request_reviewers SET decision = 'pending', decided_at = NULL WHERE decision = 'changes_requested';
         UPDATE purchase_requests SET status = 'submitted' WHERE status IN ('under_review', 'changes_needed');",
    )
    .await?;

    // 説明欄を追加する前からある家事に、初期セットと同じ名前なら初期の説明を入れる。
    // 一度埋めれば NULL は残らないので、管理者が後で消した説明を埋め直すことはない
    for (name, _, description) in chores::DEFAULT_CHORES {
        sqlx::query("UPDATE chores SET description = $1 WHERE description IS NULL AND name = $2")
            .bind(description)
            .bind(name)
            .execute(db)
            .await?;
    }
    db.execute("UPDATE chores SET description = '' WHERE description IS NULL").await?;

    // アイコン未入力の家事は以前 ✅ にしていたが、「コミット済み」に見えるので名前から選んだ絵文字に置き換える。
    // 列の既定値が ✅ のままの DB でだけ行い、最後に既定値を変えるので一度しか動かない
    // (その後に管理者が自分で ✅ を選んだ家事は変えない)
    let (old_default,): (bool,) = sqlx::query_as(
        "SELECT COALESCE(column_default LIKE '%✅%', FALSE) FROM information_schema.columns
          WHERE table_name = 'chores' AND column_name = 'icon'",
    )
    .fetch_one(db)
    .await?;
    if old_default {
        let rows: Vec<(Uuid, String)> = sqlx::query_as("SELECT id, name FROM chores WHERE icon = '✅'")
            .fetch_all(db)
            .await?;
        for (id, name) in rows {
            sqlx::query("UPDATE chores SET icon = $1 WHERE id = $2")
                .bind(chores::guess_icon(&name))
                .bind(id)
                .execute(db)
                .await?;
        }
        db.execute("ALTER TABLE chores ALTER COLUMN icon SET DEFAULT '🏠'").await?;
    }

    // 家事がまだない家族 (機能追加前からある家族) に初期セットを入れる
    let families: Vec<(Uuid,)> =
        sqlx::query_as("SELECT id FROM families f WHERE NOT EXISTS (SELECT 1 FROM chores c WHERE c.family_id = f.id)")
            .fetch_all(db)
            .await?;
    for (id,) in families {
        let mut conn = db.acquire().await?;
        chores::create_defaults(&mut conn, id).await?;
    }

    // 初期ラベルをまだ入れていない家族に入れる
    let families: Vec<(Uuid,)> =
        sqlx::query_as("SELECT id FROM families WHERE NOT labels_seeded")
        .fetch_all(db)
        .await?;
    for (id,) in families {
        let mut conn = db.acquire().await?;
        labels::create_defaults(&mut conn, id).await?;
    }

    // 種類の機能より前からあるグループに初期の種類を入れ、既存の稟議に種類を付ける
    request_types::ensure_all(db).await?;
    Ok(())
}

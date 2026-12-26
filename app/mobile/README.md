# Mobile (Expo)

RingiWoMerge の Expo Router を用いた React Native アプリ。

| 項目 | バージョン |
|------|-----------|
| Expo SDK | 58 (React Native 0.88 / React 19.3) |
| Expo Router | `expo-router@58` (SDK と同じ番号) |
| TypeScript | 6.0 |

SDK 58 は New Architecture 専用のため、Expo Go も SDK 58 対応版が必要。

## セットアップ

```bash
cd app/mobile
npm install
npm run start    # Expo Dev Tools
npm run ios      # iOS Simulator
npm run android  # Android Emulator
```

## API URL の設定

接続先は次の順に決まる ([src/api.ts](src/api.ts))。

1. 環境変数 `EXPO_PUBLIC_API_BASE_URL` (Metro の起動時に指定)。公開デモでは API が 8080 番を公開していないため、`platform/scripts/expo-demo.sh` が `https://expense.makoto-kamimura.com/api` を指定して起動する
2. Expo Go で開発中は、Metro を配信しているホストの IP の 8080 番
3. `app.json` の `expo.extra.apiUrl`

Expo Go では環境変数を指定しない限り 2 が使われるため、`app.json` を書き換えても効かない。別の接続先にしたいときは環境変数で指定する。
ローカルの Docker Compose は API を 127.0.0.1:8082 にだけ公開している。

```bash
EXPO_PUBLIC_API_BASE_URL=http://localhost:8082 npx expo start      # iOS Simulator
EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:8082 npx expo start       # Android Emulator
EXPO_PUBLIC_API_BASE_URL=https://expense.makoto-kamimura.com/api npx expo start   # 実機から公開デモの API を使う
```

## bundle id / package の設定

`app.json` の iOS の `bundleIdentifier` と Android の `package` は仮の値 (`com.example.expense`) で、実機ビルドの署名には使えない。[app.config.ts](app.config.ts) が環境変数 `APP_BUNDLE_ID` で両方を上書きするので、自分のリバースドメインを `app/mobile/.env` (git 管理外) に書く。未設定なら `app.json` の値のまま。

```bash
cp .env.example .env   # APP_BUNDLE_ID=com.yourname.expense を設定する
```

## 実機ビルド (Expo Go を使わない)

ネイティブの `ios/`・`android/` は `expo prebuild` で作る生成物で、git 管理外。

```bash
npx expo prebuild --platform ios
EXPO_PUBLIC_API_BASE_URL=https://expense.makoto-kamimura.com/api npx expo run:ios --device --configuration Release
```

`EXPO_PUBLIC_API_BASE_URL` はビルド時にアプリに焼き込まれるので、端末から届く URL を指定する。

## 実装範囲

- ログイン (JWT を SecureStore に保存)
- オンボーディング
- 稟議の一覧 (段のタブと、番 (自分の番 / 相手の番 / すべて)・種類の絞り込みの掛け合わせ。開いたときは自分の番。自分の番の行を目立たせる。ラベル表示、紐づいた稟議 (分岐元・分岐先) の折りたたみ。種類はグループの設定 (Web) で作ったもの)・作成・編集 (コミット(下書き保存) / プッシュ&プルリクエスト(レビュー依頼)、ラベルの選択)
- 稟議の複製 (詳細画面の「複製して下書きを作る」。内容をコピーした新しい下書きを作る)
- 稟議の詳細 (承認 / 再確認の依頼 / 却下 / マージ / 再オープン / コメント / 添付 / ラベルの付け外し / 分岐 / リンクプレビュー / 申請者の家事の実績)
- 変更履歴、購入済みの記録 (レシート撮影 + OCR)、まとめ資料 (話し合いの録音と文字起こし。`expo-audio`)
- ダッシュボード (稟議の件数を横一列、ラベル別の支出、自分の家事の実績)
- 表示の切り替え (自動 / ライト / ダーク。マイページ上部のボタン)
- 表示名の変更 (稟議の一覧の上部の「名前を変更」)
- マイページ (ログイン後の最初の画面。家事のコミット (すべてクリアすると自動でプッシュしてトロフィー)、推奨頻度のタブと合計所要時間、「まだ / 済み / すべて」の絞り込み、きれいな状態の見本の閲覧)
- グループ・稟議の種類・ラベル・家事の項目の管理は Web のみ

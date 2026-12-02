# くまっぷ — 野生動物 出没・捕獲記録マップ v1.3.0

熊などの野生動物の「目撃・痕跡・捕獲」を地図に記録し、家族・友人など指定した会員だけに共有するWebアプリです。

## 1. システム全体構成

```
┌──────────── スマホ / PC ブラウザ ────────────┐
│ GitHub Pages（index.html / style.css / config.js / app.js）│
│  ・Leaflet + OSM / 地理院タイル（地図）                     │
│  ・Web Speech API（連続音声入力・自動再起動）               │
│  ・Nominatim（住所自動取得） / 地理院 標高API               │
│  ・Earth Studio .esp 互換JSON生成・Google Earth Webリンク   │
│  ・LocalStorage：GAS URL・APIキー(第1〜3)・モデル設定       │
└───────────────┬──────────────────────────────┘
                │ fetch POST (Content-Type: text/plain / JSON)
                ▼
┌──────────── Google Apps Script（Webアプリ） ────────────┐
│ Code.gs：認証 / 仮パスワード / CRUD / 公開権限フィルタ      │
│          Driveアップロード・権限付き配信 / Geminiプロキシ     │
│          （APIキー第1→第2→第3 自動フォールバック）           │
└───┬───────────────┬────────────────┬──────────────┘
    ▼               ▼                ▼
 スプレッドシート     Google Drive        Gemini API
 Users/Sessions/     くまっぷ_メディア/     generateContent（解析・要約）
 Records/Permissions/ <userId>/ 写真・動画   TTS（音声合成）
 Groups/Logs         ※非公開のまま保存       MailApp（仮パスワード送信）
```

**写真・動画は Drive 上で「リンク共有しない」非公開のまま保存し、閲覧時は GAS が閲覧権限を確認してから配信します。** 共有リンク方式に比べ、URLが漏れても第三者に見られません。

## 2. スプレッドシートのシート設計

`setup()` 実行で自動作成されます。

### Users
| 列 | 内容 |
|---|---|
| userId | `U` + 8桁英数（公開相手の指定に使うID） |
| email | ログインID（小文字化） |
| nickname | 表示名 |
| passwordHash / salt | SHA-256 を300回反復したハッシュと個別ソルト |
| mustChange | `TRUE` なら次回ログインでパスワード変更を強制 |
| failCount / lockedUntil | 5回連続失敗で15分ロック |
| status | `active` / `disabled`（手動で `disabled` にすると利用停止） |
| createdAt / lastLogin / agreedAt | 日時（ISO） |

### Sessions
| token | userId | expiresAt（14日） | createdAt |

### Records
| 列 | 内容 |
|---|---|
| recordId | `R` + 12桁 |
| ownerId | 登録者の userId |
| type | `sighting`（目撃・出没）/ `trace`（痕跡）/ `capture`（捕獲） |
| animal / animalOther | 動物の種類 / その他の自由記述 |
| lat / lng / address / placeMemo | 位置・住所・地点メモ |
| date / time | 発生日 `YYYY-MM-DD` / 時刻 `HH:MM` |
| description / aiSummary | 状況説明 / AI解析結果 |
| captureJson | 捕獲情報 `{datetime,size,weight,sex,treatment,permit,division}` |
| mediaJson | 添付 `[{fileId,name,mimeType}]` |
| visibility | `private`（既定）/ `shared` |
| createdAt / updatedAt / deleted | 論理削除フラグ |

### Permissions（記録ごとの公開相手）
| recordId | granteeId | grantedBy | grantedAt |

閲覧できる条件：`ownerId = 自分` または（`visibility = shared` かつ Permissions に自分の行がある）。

### Groups（家族・友人グループ）
| groupId | ownerId | name | memberIdsJson | createdAt | updatedAt |

### Logs
| at | userId | action | detail |

## 3. GAS（バックエンド）のデプロイ

1. Googleスプレッドシートを新規作成 →「拡張機能」→「Apps Script」。
2. `gas/Code.gs` の内容をエディタに貼り付けて保存。
3. 関数 `setup` を選んで ▶実行 → 権限を承認（スプレッドシート・Drive・メール・外部通信）。
   - シートと Drive フォルダ「くまっぷ_メディア」が作られ、IDがスクリプトプロパティに保存されます。
   - 既存の Drive フォルダを使う場合は、先に「プロジェクトの設定」→「スクリプト プロパティ」で `DRIVE_FOLDER_ID` を設定してから実行します（フォルダURLの `folders/` の後ろの文字列）。
4. （任意）スクリプトプロパティ
   - `APP_URL`：GitHub PagesのURL（メール本文に記載されます）
   - `GEMINI_API_KEY_1` / `_2` / `_3`：利用者がアプリでキーを入力しない場合に使う共通キー
5. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」
   - 実行するユーザー：**自分**
   - アクセスできるユーザー：**全員**
6. 発行された `https://script.google.com/macros/s/.../exec` をコピー。

> コードを更新したら「デプロイを管理」→ 鉛筆 →「新バージョン」で再デプロイします（URLは変わりません）。

## 4. フロントエンド（GitHub Pages）への配置

1. GitHubで新規リポジトリ（例：`kumap`）を作成。
2. `index.html` `style.css` `config.js` `app.js` をリポジトリ直下にアップロード（`gas/` と README は任意）。
3. `config.js` の `GAS_URL` に手順3-6のURLを記入（空のままでも、アプリ初回起動時の設定画面で入力できます）。
   - LINE共有リンクの基点を固定したい場合は `PUBLIC_URL` に `https://<ユーザー名>.github.io/kumap/` を記入。
4. 「Settings」→「Pages」→ Branch：`main` / `(root)` → Save。
5. 数分後に `https://<ユーザー名>.github.io/kumap/` で公開されます。

## 5. 初回の動作確認

1. アプリを開く →「⚙接続設定」→ GAS URL を入れて「接続テスト」→ ✅ を確認。
2. 「新規会員登録」→ 規約4項目すべてチェック → 登録 → 仮パスワードが画面とメールに届く。
3. 仮パスワードでログイン → 本パスワード変更画面が強制表示 → 変更後に地図画面へ。
4. ⚙設定で Gemini APIキー（第1〜第3）を入れ「キーをテスト」→ フッターに使用キーの優先順位が出る。
5. 📍現在地で記録 → 写真添付 →「✨AIで状況説明を生成」→ 保存（非公開）。
6. 2人目のアカウントを作り、マイページ → 公開スイッチ → 相手のユーザーIDで追加 → 相手側の地図に表示されることを確認。
7. 記録詳細 →「共有」→ LINEで送る。

## 6. Geminiモデルの対応表（`config.js` / 設定画面で変更可）

| UI表示 | プロファイル | 既定モデルID |
|---|---|---|
| 自動モード | auto | タスクで自動選択（ナレーション→Hydrogen、写真・動画解析→Neon、複雑な作業→Carbon） |
| 日々の暮らしをサポート | 4 Hydrogen | `gemini-3.5-flash-lite` |
| 詳細な分析（New） | 4 Neon | `gemini-3.8-flash` |
| コードと複雑な作業 | 4 Carbon | `gemini-4-argon` |
| 音声読み上げ | TTS | `gemini-3.8-flash-tts` |

思考レベル：低／中／高 → Gemini 3以降は `thinkingConfig.thinkingLevel`（low / medium / high）、Gemini 2.5系は `thinkingBudget`（1024 / 8192 / 24576、または「トークン指定」）に変換して送信します。対応しないモデルでは自動的に外して再試行します。

APIキーのフォールバック：429（クォータ・レート制限）、401/403（無効・権限）、5xx、キー起因の400 のときに次の優先順位へ切り替えます。リクエスト内容の誤り（400）は切り替えずにエラーを返します。

## 7. Google Earth Studio 連携

- **🌍 Google Earthで開く**：`earth.google.com/web/@緯度,経度,標高a,距離d,35y,方位h,チルトt` 形式で現地を3D表示。
- **🎬 Earth Studio書き出し**：
  - 1地点 → 対象地点を中心に周回する16秒アニメ
  - マイページで複数選択 → 日時順に巡回するルートアニメ
  - `.esp`（Earth Studioの「Import」で読み込み）と、緯度・経度・高度・チルトを記した `_targets.json` の2ファイルを保存します。
  - 地面の標高は国土地理院の標高API（日本国内）から取得し、取れない場合は0mで計算します。
  - `.esp` は公開仕様がないため「互換JSON」です。Earth Studioのバージョンで読み込めない場合は、`_targets.json` の座標をEarth Studioのキーフレームに手入力してください。

## 8. 音声機能

- **音声入力**：`continuous = true`、`onend` で自動再起動。言葉の間が空いても「⏹停止」を押すまで追記し続けます（Chrome / Safari 推奨。iOSはSafari）。
- **読み上げ**：「🔊状況を聞く」（表示中の記録の要約）／記録詳細の「🔊読み上げ」。原稿生成時のシステムプロンプトで前置き・メタ発言を禁止し、さらにフロント（`cleanNarration`）とGAS（`cleanNarration_`）の二重フィルタで「はい、以下に〜」「読み上げてください」等の行・記号・演出指示を除去してからTTSに送ります。

## 9. セキュリティ上の注意

- パスワード再発行は**メール送信のみ**で、画面には表示しません（他人が勝手に再発行して仮パスワードを見られないようにするため）。登録有無も応答で区別しません。
- 会員検索はユーザーID／メールアドレスの**完全一致のみ**です（会員一覧が見えないようにするため）。
- APIキーは利用者の端末のLocalStorageに保存され、AI利用時にGAS経由でGoogleへ送られます。共用端末では入力しないか、GAS側のスクリプトプロパティに設定して運用してください。
- MailAppの送信上限（無料アカウントで1日100通程度）に注意してください。
- 地図タイル・Nominatim はそれぞれの利用規約の範囲で利用してください（大量アクセス時は自前のタイル・ジオコーダへの切替を推奨）。

## 10. ファイル構成

```
kumap/
├── index.html   画面（認証・地図・フォーム・各モーダル）
├── style.css    レスポンシブ（スマホはボトムシート）
├── config.js    GAS URL・モデル対応表・動物/種別定義
├── app.js       フロントエンドロジック
├── gas/Code.gs  GASバックエンド
└── README.md    本書
```

## 11. v1.2.0 追加機能

- **公開範囲（4種類）**：非公開／指定会員／登録者全員（ログイン会員）／全員（未登録者含む・ゲスト閲覧可）。
- **一括変更**：マイページで全選択・選択解除・行タップでチェック → 公開範囲を選んで「チェックした記録に一括適用」。GASの `setVisibilityBulk` で1回の通信でまとめて更新。
- **AI取り込み**（📰 写真・ニュースから）：写真（ニュース画面等）／WebニュースURL（GASの `UrlFetchApp` で本文取得）／記事テキストから、Gemini が記録候補をJSONで抽出（GASの `aiExtract`）。内容チェックとして信頼度・要確認点を付け、フロントで住所→座標（Nominatim）と既存記録との重複（同日・同動物・5km以内）を確認。「確認・編集して登録」「そのまま登録」「すべて登録」から選択。

## 12. v1.3.0 追加機能：🔎 ニュース探索（写真・キーワード → Google検索で元記事を特定）

テレビ画面の写真などはテロップしか写っていないため、場所や日時が曖昧になりがちです。v1.3.0 では写真を手がかりに**元のニュース記事をWeb検索で探し、記事本文から詳しい場所・日時を読み取って登録**できます。

**使い方**
1. 「📰 写真・ニュースから」→ 📷タブで写真を選ぶ →「🔎 この写真のニュースを探す」
   （または「🔎 ニュース探索」タブでキーワードだけでも検索可。期間：7日／30日／90日／指定なし）
2. AIが写真の文字（テロップ・放送局・番組名・地名・頭数）を読み取り、Google検索で該当報道を一覧表示。
   - 各記事に「同じ出来事／関連ニュース」「一致度」「✔記事を確認／⚠URL未確認／ⓘ自動確認不可」を表示
   - 「検索で参照したそのほかのページ」（検索の根拠になった実在ページ）も選択可
3. 記事を最大3件選び「✨ 選んだ記事から記録候補を作る」→ 記事本文を取得して既存の読み取り・内容チェックへ。
   同じ出来事の記事を複数選ぶと照らし合わせて1件にまとめます。記事を取得できないサイトは検索の要約で補い、確認事項に表示します。
4. 以降は従来どおり「確認・編集して登録」「そのまま登録」。写真を使った場合は「この写真を記録に添付」が有効です。出典欄には記事URLが入ります。

**GAS側**
- 新アクション `newsSearch`：Gemini の **Google検索グラウンディング**（`tools: [{google_search:{}}]`）で検索。
  参照元のリダイレクトURLを実URLに変換し、AIが挙げた記事URLは実在確認（404等は「URL未確認」）します。
- `aiExtract` 拡張：`urls`（最大3件）・`context`（検索要約）・写真の同時指定に対応。取得失敗した記事があっても他の材料で続行。
- **コード更新後は「デプロイを管理」→「新バージョン」で再デプロイが必要です。**

**注意**
- Google検索グラウンディングは Gemini 2.5 以降のモデルが対応。対応していないモデル選択時はエラーで案内します。
- 検索グラウンディングには無料枠を超えると課金が発生します（APIキーのプランをご確認ください）。
- AIが検索結果を読み違えることがあります。登録前に「記事を開く」で内容を確認してください。

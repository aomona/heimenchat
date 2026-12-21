# heimenchat

広場 01 にパスキーでログインし、無限キャンバス上を移動する近距離ボイスチャットの試作です。「/」キーまたは左下の吹き出しボタンで入力を開始します。変換中の文字も広場全体に共有されます。Enter で確定すると6秒後に消え、Esc で取り消せます。最大20接続です。リロードすると位置・設定・履歴はリセットされます。

PixiJS と pixi-viewport を使用します。背景ドラッグや2本指スクロールでカメラを移動し、クリック、自分のアバターのドラッグ、WASD で移動します。ピンチまたは Ctrl / ⌘ ＋ホイールでカーソルを中心にズームします。右下のミニマップは参加者と表示範囲を示します。地図をクリックするとその場所へカメラが移動します。＋／− でズーム、照準で自分の位置に戻れます。ズームしても音声の距離は変わりません。

## アカウント

初回は「アカウントを作成」で表示名とパスキーを登録します。次回は「Log in with passkey」でログインできます。セッションは7日間です。1アカウントにつき同時に1接続までです。別タブや別端末で入室すると、以前の接続と通話は終了します。現在は1アカウントにつきパスキー1つで、紛失時の再発行はありません。ローカルと本番では別々に登録してください。

認証情報の公開鍵とセッションのハッシュは広場 01 の Durable Object の SQLite に保存します。本番ホストを変更する場合は src/server.ts の許可ホストとパスキーの RP ID を確認してください。別ドメインへ登録済みパスキーは移行できません。

初回登録時と広場右上の設定モーダルで、[Boring Avatars](https://boringavatars.com/) のアイコンや自分の画像を選べます。生成はブラウザ内で行い、通話や移動位置を維持したまま変更できます。5 MB 以下の PNG・JPEG・WebP は中央を正方形に切り抜き、128 × 128 の JPEG として非公開 R2 に保存します。画像はログイン中のユーザーに表示されます。

## ローカル開発

pnpm 12 を使用します。

```sh
pnpm install
pnpm dev
```

表示された localhost の URL を2つのブラウザで開きます。認証情報がなくても移動とチャットは動作します。ローカルの Durable Object は Cloudflare Vite Plugin が起動します。

## 音声

[Cloudflare の手順](https://developers.cloudflare.com/realtime/sfu/get-started/) に従ってダッシュボードで Realtime → Serverless SFU を開き、開発用アプリを作成します。`.dev.vars.example` を `.dev.vars` にコピーし、App ID を `SFU_APP_ID`、App Secret を `SFU_APP_SECRET` に設定して開発サーバーを再起動してください。秘密値はコミットせず、VITE_ 接頭辞も付けません。ローカルでも実際の SFU 利用料が発生し得ます。

localhost または HTTPS で、双方が「音声に参加」を押してマイクを許可します。イヤホンを推奨します。参加中はマイクを送信し、退出すると送受信を停止します。

- 下部のスライダーアイコンで距離設定を開くと、青は自分の声が届く距離、ミント色は自分が聞ける距離を示します。各距離は 40〜360（2〜18 m）です。
- A から B への音量は A の発声距離と B の聴取距離の小さい方を上限に、距離に比例して下がります。逆向きは独立しています。左右位置は X 座標差で決まります。
- 境界では無音になります。頻繁な再交渉を避けるため既存の購読は境界の外側20単位まで維持します。距離は会話の演出用です。座標はクライアントが指定でき、購読解除と減衰は受信クライアントに依存するため、秘密の会話には使用できません。

## 構成

TanStack Start の SSR と WebSocket 受付を src/server.ts に統合しています。広場ごとの Durable Object が変更のあった参加者を約66ms単位でまとめて送信します。[WebSocket attachment](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) に接続単位の状態を保持し、休止復帰時に復元します。永続ストレージへの座標書き込みはありません。

[SFU API](https://developers.cloudflare.com/realtime/sfu/api/) のシグナリングのみサーバーで扱います。ブラウザは1本の PeerConnection を使い、購読差分を直列処理します。音声データはブラウザと SFU 間で流れます。回線障害・トラック失効時は再参加してください。自動復旧、通報・強固な濫用対策は未実装です。一般公開前にアクセス制御と利用量制限を追加してください。

## 検証

```sh
pnpm build
pnpm check
pnpm test
pnpm exec playwright install chromium
pnpm exec playwright test
pnpm exec wrangler deploy --dry-run
```

E2E はローカル Worker の2人同期と、模擬 SFU・仮想マイクによる WebRTC の接続手順を検証します。実 SFU は音声設定済みの開発サーバーを起動し、別のターミナルで `LIVE_AUDIO_URL=http://localhost:5173 pnpm exec playwright test live-audio` を実行すると検証できます。仮想パスキーで新規登録したテストアカウント2人が広場に入室し、双方の Web Audio 出力に信号が届くことを確認します。ほかの参加者にもテスト音が届く可能性があるため、無人の環境で実行してください。SFU の通信量を消費します。実機での聴感と休止復帰は別途確認が必要です。

## Cloudflare Workers

```sh
pnpm exec wrangler login
# 初回のみ
pnpm exec wrangler r2 bucket create heimenchat-avatars
pnpm run deploy
pnpm exec wrangler secret put SFU_APP_ID
pnpm exec wrangler secret put SFU_APP_SECRET
```

初回デプロイでは wrangler.jsonc の migration で Space を作成します。音声を使う場合は本番用の別アプリの値を上記の対話入力で登録します。pnpm 自体に deploy サブコマンドがあるため、公開には明示的に `pnpm run deploy` を使用します。

AI エージェント向けの開発ガイドは [AGENTS.md](AGENTS.md) にあります。

## MoQ

音声のメディア伝送に [Cloudflare MoQ](https://developers.cloudflare.com/moq/) を使う場合は、[MoQ API の手順](https://developers.cloudflare.com/moq/use-the-api/) に従ってこのアプリ専用のリレーを1つ作成します。`.dev.vars.example` を `.dev.vars` にコピーし、`MOQ_ACCOUNT_ID` にアカウント ID、`MOQ_RELAY_ID` にリレー ID、`MOQ_API_TOKEN` に MoQ Edit スコープの API トークンを設定して開発サーバーを再起動してください。秘密値はコミットせず、VITE_ 接頭辞も付けません。本番では `pnpm exec wrangler secret put MOQ_API_TOKEN` を実行し、`MOQ_ACCOUNT_ID` と `MOQ_RELAY_ID` も環境変数として設定します。

リレーのトークンは `src/moq.server.ts` の `issueToken` が Cloudflare API 経由で発行します。1つのリレーに作成できるトークンはデフォルトのペアを含めて最大10個までなので、ユーザーごとに発行するとすぐ上限に達します。そこで、認証済みのユーザーが広場 01 に接続する場合にのみ呼び出し、役割（publish／subscribe）ごとに1つずつ全員で共有するトークンを、広場 01 の Durable Object のストレージにキャッシュして、上限を使い果たさないようにしています。キャッシュのキーにはリレー ID と役割を含めます。

- トークンの有効期限は1時間で、キャッシュは50分ごとに更新します。漏洩時の影響を短くする代わりに、API の呼び出し回数が増えます。キャッシュは Durable Object のストレージにあるため、Worker の休止や開発サーバーの再起動をまたいで50分間再利用されます。
- 発行は広場 01 の Durable Object に一元化され、同じリレー・役割に対して同時に走る発行は1つだけです。すべての isolate が同じキャッシュを共有するため、isolate ごとにトークンが増えて上限に達することはありません。キーにリレー ID を含めるため、環境やリレーを切り替えても古いトークンが使われることはありません。
- 発行時の POST には `heimenchat-publish`／`heimenchat-subscribe` のラベルを付けます。発行したばかりのトークンはリレーの認証に伝播するまで数秒間 unauthorized になるため、初回利用時のみ約2秒待ってから返します。キャッシュからの返却は即時です。
- 同じ役割の参加者全員が同じトークンを共有するため、ユーザー個別の失効や識別はできません。トークンを入手した人は有効期限まで publish・subscribe ができてしまいます。
- 管理用の API トークンは Cloudflare API への認証にのみ使い、クライアントへ送信したりログに出力したりしません。接続トークンなどの秘密値もログに出力しません。

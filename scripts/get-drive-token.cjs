// ご自身のパソコンで、1回だけ実行する道具。Google ドライブの「読み取り専用」の許可を取り、
// GitHub の Secrets に登録する3つの値を、画面にだけ表示します(ファイルには書きません)。
//
// 使い方:  node scripts/get-drive-token.cjs  ダウンロードしたJSONのパス
//   JSON は、Google Cloud の「クライアント」で作った「デスクトップ アプリ」の認証情報です。
// 注意: 画面に出る値は、チャットやメールに貼らないでください。GitHub の画面へ直接貼ります。
const fs = require("fs");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const { URL, URLSearchParams } = require("url");

const file = process.argv[2];
if (!file) { console.error("使い方: node scripts/get-drive-token.cjs <ダウンロードしたJSONのパス>"); process.exit(1); }
const j = JSON.parse(fs.readFileSync(file, "utf8"));
const c = j.installed || j.web;
if (!c || !c.client_id || !c.client_secret) { console.error("JSONの形式が違います(デスクトップ アプリの認証情報を使ってください)"); process.exit(1); }

const state = crypto.randomBytes(16).toString("hex");
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname !== "/") { res.writeHead(404).end(); return; }
  const code = u.searchParams.get("code");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  if (u.searchParams.get("state") !== state || !code) { res.end("許可できませんでした。ターミナルを確認してください。"); console.error("許可の結果が正しくありません: " + (u.searchParams.get("error") || "")); server.close(); process.exit(1); }
  res.end("許可できました。このタブは閉じて、ターミナルに戻ってください。");
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const body = new URLSearchParams({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: redirect, grant_type: "authorization_code" }).toString();
  const r = https.request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) } }, (resp) => {
    let d = ""; resp.setEncoding("utf8"); resp.on("data", (x) => (d += x)); resp.on("end", () => {
      const t = JSON.parse(d);
      server.close();
      if (!t.refresh_token) { console.error("更新トークンを受け取れませんでした: " + (t.error_description || t.error || "不明")); console.error("すでに許可済みの場合は、https://myaccount.google.com/permissions でこのアプリを一度削除してから、もう一度実行してください。"); process.exit(1); }
      console.log("\n===== GitHub の Secrets に登録する3つの値(この画面だけに表示。他へは貼らないこと) =====");
      console.log("GDRIVE_OAUTH_CLIENT_ID     = " + c.client_id);
      console.log("GDRIVE_OAUTH_CLIENT_SECRET = " + c.client_secret);
      console.log("GDRIVE_OAUTH_REFRESH_TOKEN = " + t.refresh_token);
      console.log("=====================================================================================\n");
      process.exit(0);
    });
  });
  r.on("error", (e) => { console.error(e.message); process.exit(1); });
  r.end(body);
});
server.listen(0, "127.0.0.1", () => {
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: c.client_id, redirect_uri: redirect, response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.readonly", access_type: "offline", prompt: "consent", state,
  });
  console.log("次のURLを、ブラウザで開いてください(ご自身のGoogleアカウントで許可します):\n\n" + url + "\n");
  console.log("「Google hasn't verified this app」と出たら、「詳細」→「(アプリ名)に移動」で進めます。待っています…");
});

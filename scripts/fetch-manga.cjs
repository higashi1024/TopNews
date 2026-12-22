// Googleドライブの指定フォルダにある漫画の画像・動画(パラパラ漫画)を、public/manga/ に保存する(ニュース取得と同じ時間に実行)。
//  - 認証: サービスアカウントの鍵(GitHub の Secrets: GDRIVE_SA_KEY)。フォルダは、そのサービスアカウントに「閲覧者」で共有しておく。
//  - フォルダ: GitHub の Secrets: GDRIVE_FOLDER_ID(ドライブのフォルダURLの末尾のID)。
//  - ファイル名に日付(2026-12-22 や 20261222)があれば、その日付。なければ、ドライブでの更新日(日本時間)。
//  - 保存名は「<日付>-<ファイルIDの先頭8文字>.<拡張子>」。保存済みのものは、取り直さない。
//  - 新しい KEEP_DAYS 日より古い日付のものは、保存せず、保存済みなら削除する。
//  - 鍵・トークンは、ログに出さない。失敗しても、エラーで終了しない(ニュース取得を止めないため)。
const https = require("https");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const OUT_DIR = path.join(__dirname, "../public/manga");
const KEEP_DAYS = 7;                // 保存する日数(動画は1日4本×約2MB。サイトの容量を抑えるため7日)
const MAX_BYTES = 10 * 1024 * 1024; // 1ファイルの上限
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm" };

const b64url = (b) => Buffer.from(b).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const jstDate = (d) => new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);

function request(url, { method = "GET", headers = {}, body = null, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}`));
        resolve(binary ? buf : buf.toString("utf8"));
      });
    });
    req.on("error", reject);
    req.setTimeout(60000, () => req.destroy(new Error("タイムアウト(60秒)")));
    if (body) req.write(body);
    req.end();
  });
}

async function getToken(key) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: key.client_email, scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3000,
  }));
  const sig = b64url(crypto.createSign("RSA-SHA256").update(`${head}.${claim}`).sign(key.private_key));
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${sig}` }).toString();
  const res = await request("https://oauth2.googleapis.com/token", {
    method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) },
  });
  return JSON.parse(res).access_token;
}

function dateOf(file) {
  const m = /(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(file.name || "");
  if (m) { const d = `${m[1]}-${m[2]}-${m[3]}`; if (!isNaN(new Date(d).getTime())) return d; }
  return jstDate(new Date(file.modifiedTime));
}

async function main() {
  const rawKey = process.env.GDRIVE_SA_KEY, folderId = process.env.GDRIVE_FOLDER_ID;
  if (!rawKey || !folderId) { console.log("漫画: GDRIVE_SA_KEY / GDRIVE_FOLDER_ID が未設定のため、何もしません"); return; }
  const key = JSON.parse(rawKey);
  const token = await getToken(key);
  const auth = { Authorization: `Bearer ${token}` };

  const q = `'${folderId.replace(/'/g, "")}' in parents and trashed = false and (mimeType contains 'image/' or mimeType contains 'video/')`;
  const listUrl = "https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({
    q, pageSize: "100", orderBy: "modifiedTime desc", fields: "files(id,name,mimeType,modifiedTime,size)",
    supportsAllDrives: "true", includeItemsFromAllDrives: "true",
  }).toString();
  const files = JSON.parse(await request(listUrl, { headers: auth })).files || [];
  console.log(`漫画: ドライブのフォルダに画像・動画が${files.length}件あります`);

  const cutoff = jstDate(new Date(Date.now() - (KEEP_DAYS - 1) * 86400000));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let saved = 0;
  for (const f of files) {
    const ext = EXT[f.mimeType];
    if (!ext) { console.log(`  対象外の形式: ${f.mimeType}`); continue; }
    const date = dateOf(f);
    if (date < cutoff) continue;
    if (Number(f.size || 0) > MAX_BYTES) { console.log(`  大きすぎるため保存しません(10MB超): ${f.name}`); continue; }
    const out = path.join(OUT_DIR, `${date}-${f.id.slice(0, 8)}.${ext}`);
    if (fs.existsSync(out)) continue;
    const data = await request(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`, { headers: auth, binary: true });
    fs.writeFileSync(out, data);
    saved++; console.log(`  保存: ${path.basename(out)}(元のファイル名: ${f.name})`);
  }
  console.log(`漫画: 新しく${saved}件を保存しました`);
  for (const f of fs.readdirSync(OUT_DIR)) {
    const m = /^(\d{4}-\d{2}-\d{2})-/.exec(f);
    if (m && m[1] < cutoff) { fs.unlinkSync(path.join(OUT_DIR, f)); console.log(`  古い日付のため削除: ${f}`); }
  }
}
main().catch((e) => { console.warn(`⚠️ 漫画の取得でエラー(続行します): ${e.message}`); });

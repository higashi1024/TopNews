// Googleドライブの指定フォルダにある漫画の動画(パラパラ漫画)を、public/manga/ に保存する(ニュース取得と同じ時間に実行)。
//  - 認証(どちらか。OAuth があれば優先):
//      ・OAuth(ご自身のGoogleアカウントの読み取り許可): GDRIVE_OAUTH_CLIENT_ID / GDRIVE_OAUTH_CLIENT_SECRET / GDRIVE_OAUTH_REFRESH_TOKEN
//        (リフレッシュトークンは scripts/get-drive-token.cjs で、自分のパソコンで1回だけ取る)
//      ・サービスアカウントの鍵: GDRIVE_SA_KEY(フォルダをそのアカウントに共有しておく)
//  - フォルダ: GitHub の Secrets: GDRIVE_FOLDER_ID(ドライブのフォルダURLの末尾のID)。
//  - フォルダの構成: <GDRIVE_FOLDER_ID のフォルダ(ほっこり関連漫画)>/<YYYY-MM-DD>/<HHMMSS>/<ファイル(.mp4など)>
//    日付はフォルダ名から、時刻の順番は HHMMSS のフォルダ名から決める(ファイル名は使わない)。
//  - 保存名は「<日付>-<HHMMSS>-<ファイルIDの先頭8文字>.<拡張子>」。保存済みのものは、取り直さない。
//  - 新しい KEEP_DAYS 日より古い日付のものは、保存せず、保存済みなら削除する。
//  - 鍵・トークンは、ログに出さない。失敗しても、エラーで終了しない(ニュース取得を止めないため)。
const https = require("https");
const crypto = require("crypto");
const fs = require("fs");
const { execFileSync } = require("child_process");
const path = require("path");

const OUT_DIR = path.join(__dirname, "../public/manga");
const KEEP_DAYS = 7;                // 保存する日数(動画は1日4本×約2MB。サイトの容量を抑えるため7日)
const MAX_BYTES = 10 * 1024 * 1024; // 1ファイルの上限
// 動画だけを保存する(時刻フォルダには、動画のほかに、元になった画像も入っているため。画像は保存しない)
const EXT = { "video/mp4": "mp4", "video/webm": "webm" };

const b64url = (b) => Buffer.from(b).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const jstDate = (d) => new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);

function request(url, { method = "GET", headers = {}, body = null, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          // Google が返す理由(error / error_description など)を、短く添える。秘密の値は含まれない
          let why = "";
          try { const j = JSON.parse(buf.toString("utf8")); const e = j.error; why = [typeof e === "string" ? e : e && (e.status || e.message), j.error_description].filter(Boolean).join(" / ").slice(0, 160); } catch (_) {}
          const where = String(url).includes("oauth2.googleapis.com") ? "(認証)" : "(ドライブ)";
          return reject(new Error(`HTTP ${res.statusCode}${where}${why ? " " + why : ""}`));
        }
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

// OAuth(ご自身のアカウントの許可)で、アクセストークンをもらう
async function getTokenOAuth(clientId, clientSecret, refreshToken) {
  const body = new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }).toString();
  const res = await request("https://oauth2.googleapis.com/token", {
    method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) },
  });
  return JSON.parse(res).access_token;
}

const FOLDER = "application/vnd.google-apps.folder";
const esc = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "");

// 指定した複数のフォルダの、直下にあるもの(フォルダ・ファイル)を一覧にする
async function listChildren(parentIds, auth) {
  if (parentIds.length === 0) return [];
  const q = `(${parentIds.map((id) => `'${esc(id)}' in parents`).join(" or ")}) and trashed = false`;
  const out = []; let pageToken = "";
  do {
    const params = { q, pageSize: "200", fields: "nextPageToken,files(id,name,mimeType,modifiedTime,size,parents)", supportsAllDrives: "true", includeItemsFromAllDrives: "true" };
    if (pageToken) params.pageToken = pageToken;
    const r = JSON.parse(await request("https://www.googleapis.com/drive/v3/files?" + new URLSearchParams(params).toString(), { headers: auth }));
    out.push(...(r.files || [])); pageToken = r.nextPageToken || "";
  } while (pageToken);
  return out;
}

// 動画の最初の映像を、表紙の画像(poster)として public/manga/posters/ に保存する(ffmpeg を使う。なければ何もしない)
const POSTER_DIR = path.join(OUT_DIR, "posters");
function makePoster(videoPath) {
  const out = path.join(POSTER_DIR, path.basename(videoPath).replace(/\.[^.]+$/, ".jpg"));
  if (fs.existsSync(out)) return false;
  try {
    fs.mkdirSync(POSTER_DIR, { recursive: true });
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", videoPath, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", out], { timeout: 60000 });
    return fs.existsSync(out);
  } catch (e) { console.log(`  表紙の画像を作れませんでした(${path.basename(videoPath)}): ${String(e.message).split("\n")[0]}`); return false; }
}

// 保存済みの動画すべてについて、表紙の画像がなければ作る
function makeAllPosters() {
  if (!fs.existsSync(OUT_DIR)) return;
  let posters = 0;
  for (const f of fs.readdirSync(OUT_DIR)) if (/\.(mp4|webm)$/i.test(f) && makePoster(path.join(OUT_DIR, f))) posters++;
  if (posters) console.log(`漫画: 表紙の画像を${posters}件作りました`);
}

async function main() {
  const rawKey = process.env.GDRIVE_SA_KEY, folderId = process.env.GDRIVE_FOLDER_ID;
  const oc = process.env.GDRIVE_OAUTH_CLIENT_ID, os = process.env.GDRIVE_OAUTH_CLIENT_SECRET, orf = process.env.GDRIVE_OAUTH_REFRESH_TOKEN;
  const useOAuth = !!(oc && os && orf);
  if (!folderId || (!useOAuth && !rawKey)) { console.log("漫画: 認証の情報(GDRIVE_OAUTH_* または GDRIVE_SA_KEY)か GDRIVE_FOLDER_ID が未設定のため、ドライブの取得は行いません"); makeAllPosters(); return; }
  console.log(`漫画: 認証方式は ${useOAuth ? "OAuth(ご自身のアカウント)" : "サービスアカウント"} です`);
  const token = useOAuth ? await getTokenOAuth(oc, os, orf) : await getToken(JSON.parse(rawKey));
  if (!token) throw new Error("アクセストークンを取得できませんでした");
  const auth = { Authorization: `Bearer ${token}` };

  const cutoff = jstDate(new Date(Date.now() - (KEEP_DAYS - 1) * 86400000));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1段目: 日付のフォルダ(YYYY-MM-DD)。新しい KEEP_DAYS 日分だけ見る
  const dateFolders = (await listChildren([folderId], auth))
    .filter((f) => f.mimeType === FOLDER && /^\d{4}-\d{2}-\d{2}$/.test(f.name) && f.name >= cutoff);
  console.log(`漫画: 対象の日付フォルダは${dateFolders.length}件です(${cutoff}以降)`);
  // 2段目: その中の時刻フォルダ(HHMMSS)と、直下のファイル
  const level2 = await listChildren(dateFolders.map((f) => f.id), auth);
  const timeFolders = level2.filter((f) => f.mimeType === FOLDER);
  // 3段目: 時刻フォルダの中のファイル
  const level3 = await listChildren(timeFolders.map((f) => f.id), auth);

  const dateOfFolder = Object.fromEntries(dateFolders.map((f) => [f.id, f.name]));
  const timeOfFolder = Object.fromEntries(timeFolders.map((f) => [f.id, { date: dateOfFolder[f.parents && f.parents[0]], time: /^\d{6}$/.test(f.name) ? f.name : "000000" }]));
  const items = [];
  for (const f of level2) if (f.mimeType !== FOLDER && dateOfFolder[f.parents && f.parents[0]]) items.push({ f, date: dateOfFolder[f.parents[0]], time: "000000" });
  for (const f of level3) { const t = timeOfFolder[f.parents && f.parents[0]]; if (t && t.date) items.push({ f, date: t.date, time: t.time }); }
  console.log(`漫画: ファイルが${items.length}件見つかりました`);

  let saved = 0;
  for (const { f, date, time } of items) {
    const ext = EXT[f.mimeType];
    if (!ext) continue; // 動画以外(画像など)は保存しない
    if (Number(f.size || 0) > MAX_BYTES) { console.log(`  大きすぎるため保存しません(10MB超): ${date} ${time}`); continue; }
    const out = path.join(OUT_DIR, `${date}-${time}-${f.id.slice(0, 8)}.${ext}`);
    if (fs.existsSync(out)) continue;
    const data = await request(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`, { headers: auth, binary: true });
    fs.writeFileSync(out, data);
    saved++; console.log(`  保存: ${path.basename(out)}`);
  }
  console.log(`漫画: 新しく${saved}件を保存しました`);
  makeAllPosters();
  for (const f of fs.readdirSync(OUT_DIR)) {
    const m = /^(\d{4}-\d{2}-\d{2})-/.exec(f);
    if (m && m[1] < cutoff) { fs.unlinkSync(path.join(OUT_DIR, f)); console.log(`  古い日付のため削除: ${f}`); }
  }
  if (fs.existsSync(POSTER_DIR)) for (const f of fs.readdirSync(POSTER_DIR)) {
    const base = f.replace(/\.jpg$/, "");
    if (!fs.existsSync(path.join(OUT_DIR, base + ".mp4")) && !fs.existsSync(path.join(OUT_DIR, base + ".webm"))) fs.unlinkSync(path.join(POSTER_DIR, f));
  }
}
main().catch((e) => { console.warn(`⚠️ 漫画の取得でエラー(続行します): ${e.message}`); });

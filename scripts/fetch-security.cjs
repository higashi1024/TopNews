// セキュリティ関連のニュース(事件・事故、脆弱性、詐欺、個人情報など)を、Googleニュース(検索のRSS)から集めて、
// 日ごとに src/content/security/<日付>.json に保存する(新しい7日分だけ残す)。
//  - 1時間に1回の取得のたびに実行する。同じURLは重複させず、1日あたり最大 MAX_PER_DAY 件。
//  - 取得に失敗しても、既存のファイルは消さない(エラーで終了もしない)。
const https = require("https");
const fs = require("fs");
const path = require("path");

const OUT_DIR = path.join(__dirname, "../src/content/security");
const KEEP_DAYS = 7;
const MAX_PER_DAY = 5;
const QUERY = "情報漏えい OR 不正アクセス OR ランサムウェア OR サイバー攻撃 OR 脆弱性 OR フィッシング OR 不正送金 OR 個人情報 OR サイバーセキュリティ OR 詐欺 when:7d";
const URL = "https://news.google.com/rss/search?q=" + encodeURIComponent(QUERY) + "&hl=ja&gl=JP&ceid=JP:ja";

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; TopNewsBot/1.0)" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return get(res.headers.location).then(resolve, reject);
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      let body = ""; res.setEncoding("utf8"); res.on("data", (c) => (body += c)); res.on("end", () => resolve(body));
    }).on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getWithRetry(url) {
  let last;
  for (const wait of [0, 3000, 8000]) {
    if (wait) await sleep(wait);
    try { return await get(url); } catch (e) { last = e; console.warn(`  取得失敗(${e.message})`); }
  }
  throw last;
}
const decode = (t) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();

function parse(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g; let m;
  while ((m = re.exec(xml)) !== null) {
    const b = m[1];
    const g = (tag) => { const x = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)); return x ? decode(x[1]) : ""; };
    let title = g("title"); const source = g("source"); const url = g("link"); const pub = g("pubDate");
    if (source && title.endsWith(" - " + source)) title = title.slice(0, -(" - " + source).length);
    const t = pub ? new Date(pub) : null;
    if (!title || !url || !t || isNaN(t.getTime())) continue;
    items.push({ title, source, url, published: t.toISOString() });
  }
  return items;
}
const jstDate = (d) => new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);

async function main() {
  const today = jstDate(new Date());
  const oldest = jstDate(new Date(Date.now() - (KEEP_DAYS - 1) * 86400000));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let items = [];
  try {
    items = parse(await getWithRetry(URL));
    console.log(`✅ セキュリティのニュース: ${items.length}件取得`);
  } catch (e) {
    console.warn(`⚠️ セキュリティのニュースを取得できませんでした(既存のデータは残します): ${e.message}`);
  }
  // 日付(日本時間)ごとにまとめ、既存の分とURLで重複を除いて足す
  const byDay = {};
  for (const it of items) {
    const d = jstDate(new Date(it.published));
    if (d < oldest || d > today) continue;
    (byDay[d] = byDay[d] || []).push(it);
  }
  for (const [d, list] of Object.entries(byDay)) {
    const f = path.join(OUT_DIR, `${d}.json`);
    const prev = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).items || [] : [];
    const seen = new Set(prev.map((x) => x.url));
    const merged = [...prev, ...list.filter((x) => !seen.has(x.url))].slice(0, MAX_PER_DAY);
    fs.writeFileSync(f, JSON.stringify({ date: d, items: merged }, null, 2), "utf8");
    console.log(`💾 ${d}: ${merged.length}件`);
  }
  // 古い日のファイルを消す(新しい7日分だけ残す)
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < oldest) { fs.unlinkSync(path.join(OUT_DIR, f)); console.log(`🗑 古い日を削除: ${f}`); }
  }
}
main().catch((e) => { console.warn("⚠️ セキュリティのニュース処理でエラー(続行します):", e.message); });

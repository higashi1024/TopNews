// 漫画: public/manga/ にある画像(ファイル名が「YYYY-MM-DD-…」で始まるもの)を、日付ごとにまとめる。
// 画像は scripts/fetch-manga.cjs が Google ドライブから保存する。
import fs from "node:fs";
import path from "node:path";

export function loadManga() {
  const dir = path.resolve("public/manga");
  const byDate = {};
  if (!fs.existsSync(dir)) return byDate;
  for (const f of fs.readdirSync(dir).sort()) {
    const m = /^(\d{4}-\d{2}-\d{2})-.+\.(jpe?g|png|webp|gif|mp4|webm)$/i.exec(f);
    if (!m) continue;
    const video = /^(mp4|webm)$/i.test(m[2]);
    const posterName = f.replace(/\.[^.]+$/, ".jpg");
    const poster = video && fs.existsSync(path.join(dir, "posters", posterName)) ? `/manga/posters/${posterName}` : "";
    (byDate[m[1]] = byDate[m[1]] || []).push({ src: `/manga/${f}`, video, poster });
  }
  return byDate;
}

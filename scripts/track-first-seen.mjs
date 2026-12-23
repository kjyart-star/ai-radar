#!/usr/bin/env node
// 「처음 수집한 날」 기록 — 공모전(국내·해외)·지원사업·영화제 항목별
//   data/first-seen.json  {키: "YYYY-MM-DD"}  을 유지한다. 화면(index.html)의 「새 글」 점이 읽는다.
//   키 = index.html 의 svKey(kind, title, org) 와 같은 규칙(FNV-1a 32비트, 36진수): "contest-xxxx" / "gov-xxxx" / "festival-xxxx"
//   - 처음 보는 키: 오늘(KST). 이미 있으면 유지.
//   - 파일이 없던 첫 실행: 현재 항목 전부 "init" (한꺼번에 새 글로 뜨지 않게).
//   - 데이터에서 사라진 키: data/first-seen-gone.json 에 사라진 날을 적어 두고, 60일 넘으면 두 파일에서 함께 지운다.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const D = (f) => join(ROOT, "data", f);
const OUT = D("first-seen.json");
const GONE = D("first-seen-gone.json");
const KEEP_DAYS = 60;
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });

const read = (p, fallback) => {
  if (!existsSync(p)) return fallback;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
};

// index.html 의 svHash / svKey 를 그대로 옮긴 것 — 한 글자도 바꾸지 않는다.
function svHash(str) {
  let h = 2166136261;
  str = String(str || "");
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(36);
}
function svKey(kind, title, org) {
  return String(kind || "x") + "-" + svHash(String(title || "") + "|" + String(org || ""));
}

// 화면이 담기 키를 만드는 인자와 같게: 공모전 (title, organizer) / 지원사업 (nm, org||inst) / 영화제 (name, host)
function currentKeys() {
  const keys = new Set();
  for (const f of ["contests.json", "overseas-contests.json"]) {
    const d = read(D(f), null);
    for (const sec of ["starting_today", "ongoing", "awaiting_results"]) {
      for (const it of (d && d.sections && d.sections[sec]) || []) {
        if (it && it.title) keys.add(svKey("contest", it.title, it.organizer));
      }
    }
  }
  const gov = read(D("gov-pub.json"), null);
  for (const it of (gov && gov.items) || []) {
    if (it && it.nm) keys.add(svKey("gov", it.nm, it.org || it.inst));
  }
  const pub = read(D("pub.json"), null);
  for (const f of (pub && pub.festivals) || []) {
    if (f && f.name) keys.add(svKey("festival", f.name, f.host));
  }
  return keys;
}

const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

const keys = currentKeys();
if (!keys.size) {
  console.log("수집 데이터에서 항목을 하나도 읽지 못해 건너뛴다");
  process.exit(0);
}
const first = existsSync(OUT);
const seen = read(OUT, {});
const gone = read(GONE, {});
let added = 0;
let dropped = 0;

for (const k of keys) {
  delete gone[k];
  if (!(k in seen)) {
    seen[k] = first ? today : "init";
    added++;
  }
}
for (const k of Object.keys(seen)) {
  if (keys.has(k)) continue;
  if (!gone[k]) gone[k] = today;
  if (dayDiff(gone[k], today) > KEEP_DAYS) {
    delete seen[k];
    delete gone[k];
    dropped++;
  }
}
for (const k of Object.keys(gone)) if (!(k in seen)) delete gone[k];

const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
writeFileSync(OUT, JSON.stringify(sorted(seen), null, 1) + "\n");
writeFileSync(GONE, JSON.stringify(sorted(gone), null, 1) + "\n");
console.log(`first-seen: 현재 ${keys.size}건, 새로 기록 ${added}${first ? "" : "(첫 실행: init)"}, 정리 ${dropped}, 전체 ${Object.keys(seen).length}`);

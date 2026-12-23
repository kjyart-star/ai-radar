#!/usr/bin/env node
// AI 도구 요금·무료 조건 변경 기록
//   data/tools.json 을 직전 스냅샷(data/tools-snapshot.json)과 견주어
//   바뀐 값·추가·삭제를 data/tools-changes.json 앞에 덧붙인다(최대 300건).
//   스냅샷이 없으면 지금 내용으로 처음 만들고 기록은 남기지 않는다.
//   "확인 필요 → 값 확인"(전 값이 비어 있다가 채워진 경우)은 type:"verified" 로 구분한다.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOOLS = join(ROOT, "data", "tools.json");
const SNAP = join(ROOT, "data", "tools-snapshot.json");
const LOG = join(ROOT, "data", "tools-changes.json");
const FIELDS = ["price", "priceMonthly", "freeStart", "freeNote", "koreanUI"];
const MAX = 300;
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });

const read = (p, fallback) => {
  if (!existsSync(p)) return fallback;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
};
const empty = (v) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
const pick = (t) => Object.fromEntries([["name", t.name], ...FIELDS.map((f) => [f, empty(t[f]) ? null : t[f]])]);

const cur = read(TOOLS, null);
if (!cur || !Array.isArray(cur.tools)) {
  console.warn("tools.json 을 읽지 못해 건너뜀");
  process.exit(0);
}
const now = {};
for (const t of cur.tools) if (t && t.id) now[t.id] = pick(t);

const snap = read(SNAP, null);
if (!snap || !snap.tools) {
  writeFileSync(SNAP, JSON.stringify({ updatedAt: today, tools: now }, null, 2) + "\n");
  if (!existsSync(LOG)) writeFileSync(LOG, JSON.stringify({ updatedAt: today, changes: [] }, null, 2) + "\n");
  console.log(`스냅샷 처음 만듦 (${Object.keys(now).length}개). 기록 없음`);
  process.exit(0);
}

const found = [];
for (const [id, t] of Object.entries(now)) {
  const old = snap.tools[id];
  if (!old) {
    found.push({ date: today, id, name: t.name, field: "tool", before: null, after: "추가", type: "added" });
    continue;
  }
  for (const f of FIELDS) {
    if (JSON.stringify(old[f] ?? null) === JSON.stringify(t[f])) continue;
    found.push({
      date: today, id, name: t.name, field: f, before: old[f] ?? null, after: t[f],
      type: (old[f] ?? null) === null && t[f] !== null ? "verified" : "changed",
    });
  }
}
for (const [id, old] of Object.entries(snap.tools))
  if (!now[id]) found.push({ date: today, id, name: old.name, field: "tool", before: "있음", after: null, type: "removed" });

const log = read(LOG, { changes: [] });
const changes = [...found, ...(Array.isArray(log.changes) ? log.changes : [])].slice(0, MAX);
writeFileSync(LOG, JSON.stringify({ updatedAt: today, changes }, null, 2) + "\n");
writeFileSync(SNAP, JSON.stringify({ updatedAt: today, tools: now }, null, 2) + "\n");
console.log(`변경 ${found.length}건 기록 (누적 ${changes.length}건)`);

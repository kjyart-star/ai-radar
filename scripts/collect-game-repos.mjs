/* AI 레이더 — 게임 제작 저장소 수집기 (의존성 없음, Node 20+ 내장 fetch)
 *
 * 왜 이 파일이 있나:
 *   「AI로 게임 만들기」·게임 엔진·배우는 자료를 깃허브 검색으로 모아 data/game-repos.json 을 만든다.
 *   화면은 같은 출처의 이 파일만 읽는다(CORS·토큰 없이).
 *
 * 방식:
 *   GitHub 검색 API /search/repositories (sort=stars). 묶음(group)마다 검색어 여러 개를 돌려 합친다.
 *   비인증 한도는 분당 10회라 요청 사이 2.5초를 쉰다. GITHUB_TOKEN 이 있으면 Bearer 로 보낸다.
 *
 * 원칙(collect-youtube.mjs 와 동일):
 *   - 검색어 하나가 죽어도 나머지는 수집한다 (각각 try/catch)
 *   - 수집 0건이면 기존 파일을 덮어쓰지 않는다
 *   - 묶음 하나가 0건이면 그 묶음만 기존 값을 유지한다
 *   - 결과 JSON 에 generated(ISO) 를 넣는다. 비밀값은 쓰지 않는다
 */

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");
const OUT = "game-repos.json";
const NOW = new Date().toISOString();
const GAP_MS = 2500;          /* 요청 사이 간격 — 비인증 분당 10회 한도 */
const CAP = 15;               /* 묶음당 상위 N */
const PER_PAGE = 20;
const TWO_YEARS = 2 * 365 * 864e5;
const AI_WORD = /\b(ai|a\.i\.|llms?|gpt|chatgpt|claude|gemini|openai|anthropic|mcp|agents?|neural|diffusion|generative|genai|copilot|npc)\b|machine learning|deep learning/i;

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 묶음·검색어 ---------- */
const GROUPS = [
  {
    key: "ai",
    name: "AI로 게임 만들기",
    aiOnly: true,   /* 설명·토픽에 AI 계열 단어가 있는 것만 */
    queries: [
      "topic:game-development llm",
      "ai game generator",
      "unity mcp",
      "godot mcp",
      "llm npc",
      "topic:procedural-generation topic:ai",
    ],
  },
  {
    key: "engine",
    name: "오픈소스 게임 엔진·프레임워크",
    aiOnly: false,
    queries: ["topic:game-engine", "topic:game-framework"],
  },
  {
    key: "learn",
    name: "배우는 자료",
    aiOnly: false,
    queries: ["awesome gamedev", "topic:awesome topic:game-development", "game development tutorial"],
  },
];

/* ---------- 공통 ---------- */

async function searchOnce(q) {
  const url = "https://api.github.com/search/repositories?q=" + encodeURIComponent(q) +
    "&sort=stars&order=desc&per_page=" + PER_PAGE;
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "ai-radar-bot",
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 30000);
  try {
    const r = await fetch(url, { signal: ac.signal, headers });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    return Array.isArray(j.items) ? j.items : [];
  } finally {
    clearTimeout(t);
  }
}

function clip(s, n) {
  const t = String(s || "").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

/* GitHub 저장소 하나를 우리 모양으로. 보관·포크·2년 넘게 안 움직인 것은 null */
function toItem(r) {
  if (!r || r.archived || r.fork) return null;
  const pushed = Date.parse(r.pushed_at || "");
  if (isNaN(pushed) || Date.now() - pushed > TWO_YEARS) return null;
  return {
    name: r.full_name,
    url: r.html_url,
    desc: clip(r.description, 160),
    stars: r.stargazers_count || 0,
    lang: r.language || "",
    topics: (r.topics || []).slice(0, 5),
    updated: String(r.pushed_at || "").slice(0, 10),
  };
}

/* 묶음 하나 수집: 검색어를 차례로 돌리고, 이름으로 중복 제거, 별 많은 순 상위 CAP */
async function collectGroup(group) {
  log("[" + group.key + "] " + group.name);
  const seen = new Map();
  let first = true;
  for (const q of group.queries) {
    if (!first) await sleep(GAP_MS);
    first = false;
    try {
      const repos = await searchOnce(q);
      let kept = 0;
      for (const r of repos) {
        const it = toItem(r);
        if (!it) continue;
        if (group.aiOnly && !AI_WORD.test((r.description || "") + " " + (r.topics || []).join(" "))) continue;
        if (!seen.has(it.name)) { seen.set(it.name, it); kept++; }
      }
      log("  · " + q + ": " + repos.length + "건 중 " + kept + "개 추가");
    } catch (e) {
      log("  ! " + q + ": 실패 (" + e.message + ")");
    }
  }
  const items = [...seen.values()].sort((a, b) => b.stars - a.stars).slice(0, CAP);
  log("  = " + group.key + ": " + items.length + "개");
  return items;
}

/* 기존 파일을 읽는다(없거나 깨지면 null) */
function readExisting() {
  try { return JSON.parse(readFileSync(join(DATA, OUT), "utf8")); }
  catch (e) { return null; }
}

/* ---------- main ---------- */
async function main() {
  const fresh = [];
  for (let i = 0; i < GROUPS.length; i++) {
    if (i > 0) await sleep(GAP_MS);
    try {
      fresh.push({ group: GROUPS[i], items: await collectGroup(GROUPS[i]) });
    } catch (e) {
      log("  ! " + GROUPS[i].key + ": 실패 (" + e.message + ")");
      fresh.push({ group: GROUPS[i], items: [] });
    }
  }

  const total = fresh.reduce((n, f) => n + f.items.length, 0);
  if (!total) {
    log("  ! " + OUT + ": 수집 0건 — 기존 파일을 유지한다 (덮어쓰지 않음)");
    return;
  }

  /* 묶음 간 중복 제거: 앞 묶음(ai → engine → learn) 우선 */
  const taken = new Set();
  const old = readExisting();
  const oldGroups = new Map(((old && old.groups) || []).map((g) => [g.key, g.items || []]));
  const groups = fresh.map(({ group, items }) => {
    let list = items.filter((it) => !taken.has(it.name));
    if (!list.length && oldGroups.has(group.key)) {
      log("  · " + group.key + ": 0건 — 기존 묶음을 유지한다");
      list = oldGroups.get(group.key).filter((it) => !taken.has(it.name));
    }
    list.forEach((it) => taken.add(it.name));
    return { key: group.key, name: group.name, items: list };
  });

  if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
  writeFileSync(join(DATA, OUT), JSON.stringify({ generated: NOW, groups }, null, 1) + "\n", "utf8");
  log("  ✓ " + OUT + ": " + groups.map((g) => g.key + " " + g.items.length).join(" · "));
}

main().catch((e) => {
  log("치명적 오류:", e);
  process.exit(1);
});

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

/* ---------- 제외 · 한국어 설명 ---------- */

/* 검색에는 걸리지만 게임 만들기와 관계없는 저장소 */
const EXCLUDE = new Set([
  "Zaneris/passenger",                  /* C#·.NET 범용 IDE */
  "NPC-Worldwide/npcpy",                /* 범용 LLM·NLP 연구 라이브러리 */
  "mhxion/awesome-discord-communities", /* 프로그래머용 디스코드 모음 */
  "juliettef/IconFontCppHeaders",       /* 아이콘 글꼴 헤더 */
  "gmh5225/awesome-game-security",      /* 게임 보안·해킹 자료 */
  "JoseDeFreitas/awesome-youtubers",    /* 기술 전반 유튜버 모음 */
  "horizon-rust/horizon",               /* 마인크래프트를 다시 구현한 게임 — 제작 도구가 아님 */
]);

/* full_name → 한국어 한 줄 설명. 없는 저장소는 descKo 없이 그대로 나간다 */
const DESC_KO = {
  "CoplayDev/unity-mcp": "AI에게 Unity 편집기를 맡기는 MCP 연결 도구",
  "HKUDS/Game-Anything": "배우고 싶은 내용을 AI로 게임으로 만드는 학습 플랫폼",
  "nexu-io/opengame": "AI 코딩 에이전트로 게임을 만들고 고치는 도구",
  "EL4CTEO/blender-skills": "AI 코딩 도구에 Blender 작업법을 알려주는 스킬 모음",
  "Coding-Solo/godot-mcp": "AI가 Godot를 열고 실행·오류 확인하는 MCP 서버",
  "scenario-labs/skills": "AI로 게임용 이미지·영상·소리·3D를 만드는 스킬 모음",
  "IvanMurzak/Unity-MCP": "AI가 Unity에서 장면·코드를 고치고 테스트하는 도구",
  "hi-godot/godot-ai": "Godot 엔진에 AI를 연결하는 MCP 서버와 도구",
  "killop/anything_about_game": "게임 개발 자료를 폭넓게 모은 목록 (중국어 안내 포함)",
  "4thfever/cultivation-world-simulator": "AI 캐릭터들이 살아가는 선협(수련 판타지) 세계 시뮬레이션 게임",
  "CoderGamester/mcp-unity": "AI 코딩 도구와 Unity 편집기를 잇는 MCP 플러그인",
  "undreamai/LLMUnity": "Unity에서 AI와 대화하는 게임 캐릭터를 만드는 패키지",
  "Yuan-ManX/ai-game-devtools": "게임 제작에 쓰는 AI 도구를 분야별로 모은 목록",
  "gdquest-demos/godot-2d-space-game": "Godot로 만든 2D 우주 탐험·채굴 게임 예제",
  "genex-games/genex-desktop": "AI 에이전트가 게임을 만들고 시험하는 데스크톱 앱",
  "godotengine/godot": "2D·3D 게임을 만드는 대표 무료 오픈소스 엔진",
  "ocornut/imgui": "게임 개발 도구 화면을 만들 때 쓰는 C++ UI 라이브러리",
  "bevyengine/bevy": "Rust로 만든 단순한 구조의 무료 게임 엔진",
  "pixijs/pixijs": "웹에서 빠르게 돌아가는 2D 그래픽·게임 엔진",
  "raysan5/raylib": "코드로 게임을 배우고 만들기 쉬운 C 라이브러리",
  "4ian/GDevelop": "코딩 없이 2D·3D 게임을 만드는 오픈소스 도구",
  "BabylonJS/Babylon.js": "웹 브라우저용 3D 게임·그래픽 엔진",
  "libgdx/libgdx": "PC·모바일·웹 게임을 만드는 Java 프레임워크",
  "cocos2d/cocos2d-x": "여러 기기용 2D 게임을 만드는 C++ 프레임워크",
  "kitao/pyxel": "Python으로 옛날 감성 도트 게임을 만드는 엔진",
  "ellisonleao/magictools": "게임 제작에 쓸 도구와 자료를 모은 목록",
  "OpenRA/OpenRA": "고전 실시간 전략 게임을 되살리는 오픈소스 엔진",
  "aframevr/aframe": "브라우저에서 VR·AR 경험을 만드는 웹 프레임워크",
  "playcanvas/engine": "웹에서 2D·3D 게임을 만드는 오픈소스 그래픽 엔진",
  "MonoGame/MonoGame": "C#으로 PC·콘솔·모바일 게임을 만드는 프레임워크",
  "gamedev-skills/awesome-gamedev-agent-skills": "AI 코딩 도구용 게임 개발 스킬 모음",
  "Calinou/awesome-godot": "Godot용 무료 플러그인·스크립트·예제 목록",
  "love2d/love": "Lua로 2D 게임을 만드는 무료 프레임워크",
  "agmmnn/awesome-blender": "Blender 애드온·3D 에셋·강좌를 모은 목록",
  "love2d-community/awesome-love2d": "LÖVE 프레임워크용 라이브러리·자료 목록",
  "gbdev/awesome-gbdev": "게임보이 게임을 만드는 도구와 문서 목록",
  "dawdle-deer/awesome-learn-gamedev": "게임 개발을 배울 수 있는 학습 자료 모음",
  "Calinou/awesome-gamedev": "무료 소프트웨어·에셋 위주의 게임 제작 자료 목록",
  "pico-8/awesome-PICO-8": "작은 게임을 만드는 PICO-8 강좌·도구 목록",
  "eug/awesome-opengl": "OpenGL 그래픽 라이브러리와 학습 자료 목록",
  "StefanoCecere/awesome-opensource-unity": "Unity용 오픈소스 패키지를 모은 목록",
  "stevinz/awesome-game-engine-dev": "게임 엔진을 직접 만들 때 보는 자료 목록",
  "flame-engine/awesome-flame": "Flutter 게임 엔진 Flame의 게임·자료 목록",
  "OTFCG/Awesome-Game-Analysis": "게임 속 기술을 분석한 자료 모음",
};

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

/* GitHub 저장소 하나를 우리 모양으로. 보관·포크·2년 넘게 안 움직인 것·제외 목록은 null */
function toItem(r) {
  if (!r || r.archived || r.fork || EXCLUDE.has(r.full_name)) return null;
  const pushed = Date.parse(r.pushed_at || "");
  if (isNaN(pushed) || Date.now() - pushed > TWO_YEARS) return null;
  const ko = DESC_KO[r.full_name];
  return {
    name: r.full_name,
    url: r.html_url,
    desc: clip(r.description, 160),
    ...(ko ? { descKo: ko } : {}),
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

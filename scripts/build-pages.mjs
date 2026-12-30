#!/usr/bin/env node
// AI 레이더 — 검색 노출용 정적 페이지 생성
//
// 왜 필요한가:
//   화면(index.html)은 해시 라우팅 SPA 라서 크롤러가 개별 공모전·영화제·지원사업을
//   따로 색인할 수 없다. 같은 데이터를 항목마다 하나의 HTML 파일로 미리 찍어두면
//   검색엔진이 항목 단위로 색인하고, 사람은 거기서 SPA 로 넘어온다.
//
// 원칙:
//   - 슬러그는 한 번 정하면 바꾸지 않는다 (data/slugs.json 이 원본)
//   - 데이터에서 빠진 항목의 HTML 은 지우지 않는다 (이미 색인된 주소를 404 로 만들지 않는다)
//   - 날짜가 "미정" 이면 JSON-LD 에 날짜 필드를 아예 넣지 않는다
//   - 자동 리다이렉트 없음. 사람이 눌러서 이동한다 (예외: 합치거나 뺀 AI 도구의 옛 주소 — MOVED_TOOLS)
//   - 외부 의존성 없음 (Node 20 표준 라이브러리만)
//
// 도메인을 옮길 때:
//   아래 SITE_ORIGIN / SITE_BASE 두 줄만 고치고 워크플로(.github/workflows/collect.yml)를
//   한 번 돌리면 canonical·og:url·og:image·JSON-LD url·sitemap.xml·robots.txt 가 모두 새 주소로 다시 찍힌다.
//   주소를 여기 말고 다른 곳에 적지 않는다.

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// 주소는 이 두 줄에만 둔다. 나머지는 전부 여기서 조립한다.
// 자체 도메인(CNAME)이라 저장소가 도메인 루트에 서빙된다 — 프로젝트 경로 접두어가 없다.
// github.io 프로젝트 사이트로 되돌릴 일이 있으면 SITE_BASE 를 `${SITE_ORIGIN}/저장소이름` 으로 바꾼다.
const SITE_ORIGIN = "https://ai-radar.kr";
const SITE_BASE = SITE_ORIGIN;

const SITE_NAME = "AI 레이더";
const OG_IMAGE = `${SITE_BASE}/assets/og-cover.png`; // 1200×630 공용 대표 이미지

// GA4 측정 ID 도 주소와 같은 규칙 — 여기 한 줄에만 두고 나머지는 조립해 쓴다.
const GA_ID = "G-9FBZV3FKFK";

const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });

/* ── 문자열 유틸 ─────────────────────────────────────────────── */

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const norm = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

const clip = (v, n) => {
  const s = norm(v);
  return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…";
};

const hash6 = (key) => createHash("sha1").update(key).digest("hex").slice(0, 6);

function slugBase(text) {
  const s = norm(text)
    .normalize("NFC")
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
  return s || "item";
}

/* ── 날짜 ────────────────────────────────────────────────────── */

// "2026-09-11" / "2026-09-11 예정" → "2026-09-11".  "미정" / "" / 그 외 → null
//
// 2015년 이전은 버린다: Devpost 수집분에 시작일이 "2001-10-16" 으로 들어온 항목이 있다
// (2026년 해커톤인데 연도만 2001). 형식은 맞지만 구조화 데이터로 내보내면 안 되는 값이다.
function isoDate(v) {
  const s = norm(v);
  if (!s || s === "미정") return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [, y, mo, d] = m;
  if (+y < 2015 || +mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
  return `${y}-${mo}-${d}`;
}

const shortDate = (v) => {
  const iso = isoDate(v);
  return iso ? `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}` : null;
};

const dateOf = (stamp) => {
  const m = norm(stamp).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : today;
};

// 조사 고르기: josa("카카오", "이/가") → "가", josa("네이버", "을/를") → "를", josa("서울", "으로/로") → "로".
// 한글은 받침 유무, 숫자는 읽는 소리(0 1 3 6 7 8 받침 있음), 영문은 끝소리 l m n r 만 받침으로 본다.
// 영문 이름은 읽는 법이 갈려 틀릴 수 있으니, 도구 이름처럼 영문이 많은 자리는 조사가 필요 없게 문장을 쓴다.
function josa(word, pair) {
  const [withJong, noJong] = pair.split("/");
  const c = Array.from(String(word ?? "").trim().replace(/[^\p{L}\p{N}]+$/u, "")).pop() || "";
  let has = false, rieul = false;
  if (/[가-힣]/.test(c)) {
    const j = (c.charCodeAt(0) - 0xac00) % 28;
    has = j > 0;
    rieul = j === 8;
  } else if (/[0-9]/.test(c)) {
    has = "013678".includes(c);
    rieul = c === "1" || c === "8";
  } else if (/[a-z]/i.test(c)) {
    has = "lmnr".includes(c.toLowerCase());
    rieul = "lr".includes(c.toLowerCase());
  }
  return withJong === "으로" && has && !rieul ? withJong : withJong === "으로" ? noJong : has ? withJong : noJong;
}

// today → iso 까지 남은 일수. 날짜 문자열을 그대로 Date 에 넣으면 실행 서버의
// 표준시대·서머타임에 따라 하루가 밀린다. 연·월·일을 떼어 Date.UTC 로만 계산한다.
const dday = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000);
};

// 남은 일수 표시. 이미 지난 날짜는 null — 지난 마감을 "D--3" 으로 보여줄 이유가 없다.
const ddayLabel = (v) => {
  const iso = isoDate(v);
  if (!iso) return null;
  const n = dday(iso);
  return n === 0 ? "오늘 마감" : n > 0 ? `D-${n}` : null;
};

// 아직 접수 중인가 — ISO 문자열은 사전순 비교가 곧 날짜 비교다
const stillOpen = (v) => {
  const iso = isoDate(v);
  return iso && iso >= today ? iso : null;
};

/* ── 슬러그 대장 ─────────────────────────────────────────────── */

const SLUGS_PATH = join(ROOT, "data", "slugs.json");
let slugStore = { version: 1, entries: {} };
if (existsSync(SLUGS_PATH)) {
  try {
    const parsed = JSON.parse(readFileSync(SLUGS_PATH, "utf8"));
    if (parsed && parsed.entries) slugStore = { version: 1, entries: parsed.entries };
  } catch {
    console.warn("slugs.json 을 읽지 못해 새로 만든다");
  }
}

// 같은 종류(contest/festival/funding) 안에서만 슬러그 충돌을 본다
const takenByKind = new Map();
for (const [key, entry] of Object.entries(slugStore.entries)) {
  const kind = key.split("|")[0];
  if (!takenByKind.has(kind)) takenByKind.set(kind, new Map());
  takenByKind.get(kind).set(entry.slug, key);
}

function slugFor(kind, identityKey, title) {
  const existing = slugStore.entries[identityKey];
  if (existing) {
    existing.last_seen = today;
    return existing.slug;
  }
  if (!takenByKind.has(kind)) takenByKind.set(kind, new Map());
  const taken = takenByKind.get(kind);
  const base = `${slugBase(title)}-${hash6(identityKey)}`;
  let slug = base;
  for (let n = 2; taken.has(slug) && taken.get(slug) !== identityKey; n++) slug = `${base}-${n}`;
  taken.set(slug, identityKey);
  slugStore.entries[identityKey] = { slug, first_seen: today, last_seen: today };
  return slug;
}

/* ── 페이지 껍데기 ───────────────────────────────────────────── */

// 주석은 CSS 문자열이 아니라 여기에 둔다 — 문자열 안에 쓰면 458장에 그대로 실려 나간다.
//   .go       원문으로 넘어가는 버튼이 이 페이지의 1순위 행동이다. 눌러야 할 것처럼 채운다(.sec 는 보조)
//   .nx-*     다음 행동 블록. 카드 열은 minmax(0,1fr) 이라야 긴 제목이 375px 를 밀어내지 않는다
//   420px 이하  dl 의 7.5rem 라벨 열은 좁은 화면에서 값 자리를 다 먹는다 — 한 열로 편다
function styles() {
  return `:root{color-scheme:dark;--bg:#1a1a1a;--fg:#fff;--muted:#979797;--line:rgba(255,255,255,.08);--link:#fff;--card:rgba(255,255,255,.05);--card2:rgba(255,255,255,.09);--radar:#b6ff3f;--warn-bg:rgba(255,143,120,.1);--warn-fg:#ff8f78;--warn-line:rgba(255,143,120,.35)}
*{box-sizing:border-box}
body{margin:0;padding:0 1.25rem 4rem;background:var(--bg);color:var(--fg);line-height:1.7;
font-family:"Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif;
font-size:16px;word-break:keep-all;overflow-wrap:anywhere;-webkit-text-size-adjust:100%}
main,.sh-in,.sf-in{max-width:52rem;margin:0 auto}
main{padding-top:1.6rem}
h1{font-size:1.7rem;line-height:1.35;margin:0 0 .5rem;letter-spacing:-.01em}
h2{font-size:1.15rem;margin:2.2rem 0 .6rem;padding-bottom:.4rem;border-bottom:1px solid var(--line)}
h3{font-size:1rem;margin:1.4rem 0 .3rem}
p{margin:.7rem 0}
a{color:var(--link);text-decoration:underline;text-decoration-color:rgba(255,255,255,.35);text-underline-offset:3px}
a:hover{text-decoration-color:var(--radar)}
:focus-visible{outline:2px solid #fff;outline-offset:3px}
.lede{color:var(--muted);margin:0 0 1.6rem}
.sh{padding:1rem 0;border-bottom:1px solid var(--line);margin-bottom:.4rem}
.sh-in{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem .9rem}
.sh .brand{font-weight:800;font-size:1.05rem;text-decoration:none;margin-right:.4rem;letter-spacing:-.01em}
.sh .brand i{font-style:normal;color:var(--radar)}
.sh nav{display:flex;flex-wrap:wrap;gap:.35rem}
.sh nav a{display:inline-flex;align-items:center;min-height:36px;padding:0 .85rem;border-radius:999px;background:var(--card);
color:#d8d8d8;text-decoration:none;font-size:.88rem}
.sh nav a:hover{background:var(--card2);color:#fff}
.sh nav a.on{color:var(--radar)}
.sf{margin-top:3.5rem;padding-top:1.4rem;border-top:1px solid var(--line);color:var(--muted);font-size:.86rem}
.sf a{color:var(--muted);margin-right:1rem}
.sf p{margin:.5rem 0}
dl{display:grid;grid-template-columns:7.5rem 1fr;gap:.45rem 1rem;margin:1.4rem 0;padding:1rem 1.1rem;
background:var(--card);border:1px solid var(--line);border-radius:16px}
dt{color:var(--muted);font-size:.9rem}
dd{margin:0}
ul,ol{margin:.6rem 0;padding-left:1.2rem}
li{margin:.5rem 0}
.src{color:var(--muted);font-size:.88rem}
.closed{margin:0 0 1.2rem;padding:.85rem 1rem;border:1px solid var(--warn-line);border-radius:14px;
background:var(--warn-bg);color:var(--warn-fg);line-height:1.6}
.closed a{color:var(--warn-fg);font-weight:600}
.go{display:inline-flex;align-items:center;max-width:100%;min-height:44px;margin:.4rem .5rem .4rem 0;padding:.55rem 1.3rem;
border:1px solid #fff;border-radius:999px;background:#fff;color:#1a1a1a;text-decoration:none;font-weight:700}
.go:hover{background:#e9e9e9}
.go.sec{background:transparent;border-color:rgba(255,255,255,.28);color:#fff;font-weight:600}
.go.sec:hover{background:var(--card2)}
.nx-top h2{margin-top:1.2rem}
.nx-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.6rem;margin:.9rem 0}
.nx-card{display:block;min-width:0;max-width:100%;padding:.8rem .9rem;border:1px solid var(--line);
border-radius:16px;background:var(--card);text-decoration:none}
.nx-card b{display:block;font-size:.92rem;line-height:1.45}
.nx-card .dd{display:inline-block;margin-top:.45rem;padding:0 .5rem;border-radius:999px;
background:rgba(182,255,63,.14);color:var(--radar);font-size:.8rem;font-weight:700}
.nx-card .mt{display:block;margin-top:.25rem;color:var(--muted);font-size:.8rem}
nav.back{margin-top:2.6rem;padding-top:1rem;border-top:1px solid var(--line);font-size:.92rem}
nav.back a{margin-right:1rem}
.crumb{font-size:.84rem;color:var(--muted);margin:0 0 1rem}
.crumb a{color:var(--muted);text-decoration:none}
.crumb a:hover{color:#fff}
.th{display:flex;align-items:center;gap:1rem;margin:0 0 .6rem}
.th h1{margin:0}
.lg{width:56px;height:56px;border-radius:14px;background:#fff;object-fit:contain;flex:none}
.lg.sm{width:36px;height:36px;border-radius:10px}
.lg.ph{display:inline-flex;align-items:center;justify-content:center;background:var(--card2);color:#fff;font-weight:800}
.chips{display:flex;flex-wrap:wrap;gap:.4rem;margin:.3rem 0 1rem;padding:0;list-style:none}
.chips li{margin:0;padding:.1rem .7rem;border-radius:999px;background:var(--card2);font-size:.82rem;color:#e6e6e6}
.chips li.own{background:rgba(182,255,63,.16);color:var(--radar)}
.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.7rem;margin:1rem 0;padding:0;list-style:none}
.cards li{margin:0}
.card{display:flex;gap:.8rem;height:100%;min-width:0;padding:.85rem .95rem;border:1px solid var(--line);border-radius:16px;background:var(--card);text-decoration:none}
.card:hover{background:var(--card2)}
.card b{display:block;line-height:1.4}
.card .ds{display:block;color:#cfcfcf;font-size:.88rem;line-height:1.5;margin-top:.15rem}
.card .mt{display:block;color:var(--muted);font-size:.8rem;margin-top:.3rem;line-height:1.5}
.tw{overflow-x:auto;margin:1rem 0;border:1px solid var(--line);border-radius:16px}
table{border-collapse:collapse;width:100%;min-width:34rem;font-size:.9rem}
th,td{padding:.6rem .8rem;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:600;font-size:.82rem;background:var(--card);white-space:nowrap}
tr:last-child td{border-bottom:0}
td.n{white-space:nowrap}
td:first-child{min-width:9rem}
.tn{display:inline-flex;align-items:center;gap:.5rem}
.note{padding:.8rem 1rem;border:1px solid var(--line);border-radius:14px;background:var(--card);color:#cfcfcf;font-size:.9rem}
.ways{list-style:none;padding:0}
.ways li{padding:.7rem .95rem;border:1px solid var(--line);border-radius:14px;background:var(--card)}
@media (max-width:640px){.nx-grid,.cards{grid-template-columns:1fr}h1{font-size:1.45rem}}
@media (max-width:420px){dl{grid-template-columns:1fr;gap:.2rem}dd{margin-bottom:.5rem}.lg{width:44px;height:44px}}`;
}

function jsonLd(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

// 방문 측정. async 라 첫 페인트를 막지 않는다.
const gaSnippet = () =>
  `<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_ID}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${GA_ID}')</script>`;

// 공통 머리·바닥. 메뉴는 본 화면(index.html)의 메뉴와 같은 이름을 쓴다.
const NAV_LINKS = [
  ["공모전", "contests/"],
  ["영화제", "festivals/"],
  ["지원사업", "funding/"],
  ["AI 도구", "tools/"],
  ["순위", "ranking/"],
  ["레시피", "recipes/"],
  ["구독료 계산기", "subscriptions/"],
  ["브리핑", "briefing/"],
];
const HUB_PATHS = new Set(["contests/", "festivals/", "funding/", "briefing/", "tools/", "ranking/", "recipes/", "subscriptions/", "compare/", "weekly/", "about/", "calendar/"]);
const siteLd = () => [
  { "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: `${SITE_BASE}/`, inLanguage: "ko" },
  { "@context": "https://schema.org", "@type": "Organization", name: SITE_NAME, url: `${SITE_BASE}/`, logo: `${SITE_BASE}/assets/appleseed-logo.png`, parentOrganization: { "@type": "Organization", name: "애플시드" } },
];
function siteHeader(path) {
  const links = NAV_LINKS.map(
    ([label, p]) => `<a href="${SITE_BASE}/${p}"${path.startsWith(p) ? ' class="on"' : ""}>${esc(label)}</a>`
  ).join("");
  return `<header class="sh"><div class="sh-in"><a class="brand" href="${SITE_BASE}/">AI <i>레이더</i></a><nav aria-label="주요 메뉴">${links}<a href="${SITE_BASE}/#board">커뮤니티</a></nav></div></header>`;
}
function siteFooter() {
  return `<footer class="sf"><div class="sf-in"><p><a href="${SITE_BASE}/">AI 레이더 홈</a><a href="${SITE_BASE}/#board">커뮤니티</a><a href="${SITE_BASE}/about/">소개</a><a href="${SITE_BASE}/calendar/">마감 캘린더</a><a href="${SITE_BASE}/weekly/">주간 정리</a><a href="${SITE_BASE}/feed.xml">RSS</a><a href="${SITE_BASE}/privacy/">개인정보처리방침</a><a href="${SITE_BASE}/terms/">이용약관</a></p><p>AI 레이더는 공개된 정보를 모아 보여 주는 서비스입니다. 마감·요금은 바뀔 수 있으니 신청 전에 원문에서 다시 확인하세요.</p></div></footer>`;
}

// path: "contests/foo.html" 또는 "contests/" (허브)
function page({ path, title, description, ogType = "website", ld, body }) {
  const url = `${SITE_BASE}/${path}`;
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:type" content="${esc(ogType)}">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:locale" content="ko_KR">
<meta property="og:image" content="${esc(OG_IMAGE)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(OG_IMAGE)}">
<link rel="alternate" type="application/rss+xml" title="AI 레이더 — 주간 브리핑" href="${SITE_BASE}/feed.xml">
<link rel="alternate" type="application/rss+xml" title="AI 레이더 — 마감 임박" href="${SITE_BASE}/feed-deadlines.xml">
${gaSnippet()}
<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<style>${styles()}</style>
${[...(Array.isArray(ld) ? ld : [ld]), ...(HUB_PATHS.has(path) ? siteLd() : [])].map((o) => `<script type="application/ld+json">${jsonLd(o)}</script>`).join("\n")}
</head>
<body>
${siteHeader(path)}
<main>
${body}${/확인일|수집일/.test(body) ? "" : `\n<p class="src">자료 수집일 ${today} · 출처: 본문의 원문 링크</p>`}
</main>
${siteFooter()}
</body>
</html>
`;
}

const written = [];
function emit(path, html) {
  const full = join(ROOT, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, html);
  written.push(path);
}

// 항목 페이지는 루프 안에서 바로 찍지 않고 모아둔다.
// "마감이 가까운 다른 항목 3개"를 고르려면 전체 목록이 다 모인 뒤여야 하기 때문이다.
// body 를 문자열이 아니라 함수로 받아, 루프가 다 끝난 뒤 한 번에 펼친다.
const deferred = [];
const defer = (path, meta, bodyFn) => deferred.push({ path, meta, bodyFn });

function dl(rows) {
  const items = rows.filter(([, v]) => norm(v)).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`);
  return items.length ? `<dl>\n${items.join("\n")}\n</dl>` : "";
}

function backNav(spaHash, hubPath, hubLabel) {
  return `<nav class="back">
<a href="${SITE_BASE}/${hubPath}">${esc(hubLabel)}</a>
<a href="${SITE_BASE}/#${spaHash}">AI 레이더에서 보기</a>
<a href="${SITE_BASE}/">AI 레이더 홈</a>
</nav>`;
}

// 원본 데이터의 url 이 "미정" 인 항목이 있다. 링크 자리에 그대로 쓰면 죽은 링크가 된다.
// 진짜 http(s) 주소일 때만 주소로 취급하고, 아니면 링크를 아예 만들지 않는다.
const httpUrl = (v) => (/^https?:\/\//i.test(norm(v)) ? norm(v) : "");

function outbound(url, label, cls = "") {
  const href = httpUrl(url);
  if (!href) return "";
  return `<p><a class="go${cls ? " " + cls : ""}" href="${esc(href)}" target="_blank" rel="noopener">${esc(label)} →</a></p>`;
}

// 제목 = 항목명 + 핵심사실. 60자를 넘으면 사실이 아니라 항목명을 줄인다.
function headline(name, facts) {
  const suffix = facts ? ` — ${facts}` : "";
  const budget = Math.max(12, 60 - suffix.length);
  return clip(name, budget) + suffix;
}

// 제목·설명이 다른 페이지와 겹치면 검색엔진이 한쪽을 버린다.
// 짧게 자른 결과가 겹칠 때는 자르지 않은 원문(fallback)으로 되돌린다.
const usedTitles = new Set();
const usedDescs = new Set();
function uniqueText(used, primary, fallback, max) {
  if (!used.has(primary)) {
    used.add(primary);
    return primary;
  }
  let text = clip(fallback, max);
  for (let n = 2; used.has(text); n++) text = `${clip(fallback, max - 5)} (${n})`;
  used.add(text);
  return text;
}
const uniqueTitle = (primary, fallback) => uniqueText(usedTitles, primary, fallback, 90);
const uniqueDesc = (primary, fallback) => uniqueText(usedDescs, primary, fallback, 160);

// Devpost 수집분은 summary 가 "상금 $0" 한 줄뿐인 경우가 있다.
// 0원은 정보가 아니라 오해를 부르는 값이라 아예 없는 것으로 본다. "상금 $25" 같은 값은 그대로 쓴다.
const ZERO_PRIZE = /^상금\s*[$€£¥₩₹]?\s*0(?:[.,]0+)?$/;
const usefulSummary = (v) => {
  const s = norm(v);
  return !s || ZERO_PRIZE.test(s) ? "" : s;
};

// 설명이 너무 짧으면 검색 결과에서 아무 쓸모가 없다.
// 없는 말을 지어내지 않고, 가지고 있는 사실을 우선순위대로 더 붙여 최소 길이를 넘긴다.
function describe(primary, extras = [], min = 40) {
  const parts = primary.map(norm).filter(Boolean);
  for (const e of extras) {
    if (parts.join(" · ").length >= min) break;
    const v = norm(e);
    if (v && !parts.includes(v)) parts.push(v);
  }
  return parts.join(" · ");
}

/* ── 데이터 읽기 ─────────────────────────────────────────────── */

function loadJson(rel) {
  const p = join(ROOT, rel);
  if (!existsSync(p)) {
    console.warn(`${rel} 없음 — 건너뛴다`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    console.warn(`${rel} 파싱 실패 — 건너뛴다: ${e.message}`);
    return null;
  }
}

const contestsData = loadJson("data/contests.json");
const overseasData = loadJson("data/overseas-contests.json");
const pubData = loadJson("data/pub.json");
const govData = loadJson("data/gov-pub.json");
const briefData = loadJson("data/brief.json");

// 브리핑은 화면(index.html)처럼 자체 수집분(brief.json)이 같은 날짜의 pub.json 보다 앞선다.
// brief.json 은 하루치만 남으므로 지난 날짜는 pub.json 을 쓴다. 같은 날짜는 배열 앞선 것이 이긴다.
const REPORTS = [
  ...(briefData && briefData.content ? [briefData] : []),
  ...(pubData && Array.isArray(pubData.reports) ? pubData.reports : []),
];

// priority: 접수 중인 항목을 접수 마감된 항목보다 위에 둔다
const sitemap = []; // {path, lastmod, priority}
const addUrl = (path, lastmod, priority = "0.7") => sitemap.push({ path, lastmod, priority });

/* ── 공모전 ──────────────────────────────────────────────────── */

const contestGroups = []; // {label, overseas, bucket, items:[{item,slug,path}]}
const seenContest = new Set();
const BUCKETS = [
  ["ongoing", "진행중"],
  ["awaiting_results", "결과 대기"],
];

for (const [data, isOverseas, scopeLabel, lastmod] of [
  [contestsData, false, "국내", contestsData ? dateOf(contestsData.generated_at) : today],
  [overseasData, true, "해외", overseasData ? dateOf(overseasData.generated_at) : today],
]) {
  if (!data || !data.sections) continue;
  for (const [bucket, bucketLabel] of BUCKETS) {
    const list = Array.isArray(data.sections[bucket]) ? data.sections[bucket] : [];
    const closed = bucket === "awaiting_results"; // 접수는 끝나고 결과를 기다리는 중
    const group = {
      label: `${scopeLabel} · ${bucketLabel}`,
      id: `${bucket === "ongoing" ? "ongoing" : "closed"}${isOverseas ? "-overseas" : ""}`,
      items: [],
    };
    for (const item of list) {
      const title = norm(item.title);
      if (!title) continue;
      const key = `contest|${title}|${norm(item.organizer)}`;
      if (seenContest.has(key)) continue;
      seenContest.add(key);

      const slug = slugFor("contest", key, title);
      const path = `contests/${slug}.html`;
      const url = `${SITE_BASE}/${path}`;

      const end = isoDate(item.submission_end);
      const start = isoDate(item.submission_start);
      const md = shortDate(item.submission_end);
      const facts = [md ? `마감 ${md}` : null, norm(item.organizer) || null].filter(Boolean).join(" · ");
      const pageTitle = uniqueTitle(headline(title, facts), `${title}${facts ? " — " + facts : ""}`);
      // status 필드가 섹션과 어긋난 항목이 10건 있다(마감 섹션인데 "진행중").
      // 한 페이지에서 두 말을 하지 않도록, 마감 섹션이면 섹션 쪽을 따른다.
      const statusText = closed ? "발표 대기" : norm(item.status);
      const summary = usefulSummary(item.summary);
      const deadlineFact = norm(item.submission_end) ? `마감 ${norm(item.submission_end)}` : "";
      const organizerFact = norm(item.organizer) ? `주최 ${norm(item.organizer)}` : "";
      // 쓸 만한 요약이 없으면 공모전 이름이 곧 설명이다. 없는 말을 채워 넣지 않는다.
      const descBase = describe(
        summary ? [deadlineFact, organizerFact, summary] : [title, deadlineFact, organizerFact],
        [
          norm(item.category),
          isOverseas ? norm(item.country) : "국내",
          start && end ? `접수 ${start} ~ ${end}` : "",
          statusText,
        ]
      );
      const description = uniqueDesc(clip(descBase, 160), `${title} · ${descBase}`);

      const ld =
        start || end
          ? {
              "@context": "https://schema.org",
              "@type": "Event",
              name: title,
              description,
              url,
              ...(start ? { startDate: start } : {}),
              ...(end ? { endDate: end } : {}),
              ...(norm(item.organizer)
                ? { organizer: { "@type": "Organization", name: norm(item.organizer) } }
                : {}),
              eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
              eventStatus: "https://schema.org/EventScheduled",
              location: { "@type": "VirtualLocation", url: httpUrl(item.url) || url },
            }
          : { "@context": "https://schema.org", "@type": "WebPage", name: title, description, url };

      const period =
        norm(item.submission_start) && norm(item.submission_end)
          ? `${norm(item.submission_start)} ~ ${norm(item.submission_end)}`
          : "";

      // 마감된 공모전도 이름으로 검색해 들어온다. 페이지는 남기되,
      // 들어온 사람이 헛걸음하지 않도록 상태를 먼저 알리고 접수 중인 목록으로 보낸다.
      // 목록으로 보내는 링크는 바로 아래 nextActions 가 건수까지 붙여 내보낸다.
      // 같은 곳으로 가는 버튼을 두 번 쌓지 않는다.
      const closedNotice = closed
        ? `<p class="closed"><strong>접수가 마감되었습니다.</strong> 현재 결과 발표를 기다리는 공모전입니다.</p>`
        : "";

      // 마감된 페이지는 그냥 두면 100% 이탈이다 — 다음 행동을 아래가 아니라 안내문 바로 밑에 둔다.
      defer(
        path,
        { path, title: pageTitle, description, ogType: "website", ld },
        () => `<h1>${esc(title)}</h1>
${closedNotice}
${closed ? nextActions({ kind: "contest", selfUrl: url, emphasis: "top" }) : ""}
<p class="lede">${esc([norm(item.category), isOverseas ? norm(item.country) : "국내", statusText].filter(Boolean).join(" · "))}</p>
${dl([
  ["접수 마감", item.submission_end],
  ["접수 기간", period],
  ["결과 발표", item.result_date],
  ["주최·주관", item.organizer],
  ["분류", item.category],
  ["국가", isOverseas ? item.country : ""],
  ["진행 상태", statusText],
])}
${closed ? outbound(item.url, "공모 요강 원문 보기", "sec") : outbound(item.url, "신청하기 · 공모 요강 원문")}
${summary ? `<p>${esc(summary)}</p>` : ""}
${norm(item.evidence) ? `<p class="src">${esc(norm(item.evidence))}</p>` : ""}
${nextActions({ kind: "contest", selfUrl: url, emphasis: closed ? "bottom" : "all" })}
${backNav("contests", "contests/", "공모전 전체 보기")}`
      );
      addUrl(path, lastmod, closed ? "0.4" : "0.8");
      group.items.push({
        name: title,
        url,
        deadline: norm(item.submission_end) || "미정",
        host: norm(item.organizer),
        orig: httpUrl(item.url),
      });
    }
    if (group.items.length) contestGroups.push(group);
  }
}

/* ── 영화제·페스티벌 ─────────────────────────────────────────── */

const festivalList = [];
const seenFestival = new Set();
const pubLastmod = pubData ? dateOf(pubData.generated) : today;

for (const f of pubData && Array.isArray(pubData.festivals) ? pubData.festivals : []) {
  const name = norm(f.name);
  if (!name) continue;
  const key = `festival|${name}|${norm(f.host)}`;
  if (seenFestival.has(key)) continue;
  seenFestival.add(key);

  const slug = slugFor("festival", key, name);
  const path = `festivals/${slug}.html`;
  const url = `${SITE_BASE}/${path}`;

  const deadline = isoDate(f.deadline);
  const eventStart = isoDate(f.event); // event 는 자유 텍스트 — 엄격한 ISO 로 시작할 때만 쓴다
  const facts = [`출품마감 ${norm(f.deadline) || "미정"}`, norm(f.place) || null].filter(Boolean).join(" · ");
  const pageTitle = uniqueTitle(headline(name, facts), `${name}${facts ? " — " + facts : ""}`);
  const descBase = describe(
    [
      `출품마감 ${norm(f.deadline) || "미정"}`,
      norm(f.host) ? `주최 ${norm(f.host)}` : "",
      norm(f.note),
    ],
    [norm(f.place), norm(f.region), norm(f.event) ? `행사 ${norm(f.event)}` : ""]
  );
  const description = uniqueDesc(clip(descBase, 160), `${name} · ${descBase}`);

  const ld =
    eventStart || deadline
      ? {
          "@context": "https://schema.org",
          "@type": "Event",
          name,
          description,
          url,
          ...(eventStart ? { startDate: eventStart } : {}),
          ...(norm(f.host) ? { organizer: { "@type": "Organization", name: norm(f.host) } } : {}),
          eventStatus: "https://schema.org/EventScheduled",
          ...(norm(f.place)
            ? { location: { "@type": "Place", name: norm(f.place), address: norm(f.place) } }
            : {}),
        }
      : { "@context": "https://schema.org", "@type": "WebPage", name, description, url };

  defer(
    path,
    { path, title: pageTitle, description, ogType: "website", ld },
    () => `<h1>${esc(name)}</h1>
<p class="lede">${esc([norm(f.region), norm(f.place)].filter(Boolean).join(" · "))}</p>
${dl([
  ["출품 마감", f.deadline],
  ["행사 일정", f.event],
  ["주최", f.host],
  ["장소", f.place],
  ["지역", f.region],
])}
${outbound(f.url, "출품 신청 · 공식 페이지")}
${norm(f.note) ? `<p>${esc(norm(f.note))}</p>` : ""}
${nextActions({ kind: "festival", selfUrl: url })}
${backNav("festivals", "festivals/", "영화제 전체 보기")}`
  );
  addUrl(path, pubLastmod);
  festivalList.push({ name, url, deadline: norm(f.deadline) || "미정", host: norm(f.host), orig: httpUrl(f.url) });
}

/* ── 지원사업 ────────────────────────────────────────────────── */

const fundingList = [];
const seenFunding = new Set();
const govLastmod = govData ? dateOf(govData.generated) : today;

/* index.html 의 GOV_AI_RE 와 같은 판정. 화면 기본값(govAiOnly=true)이 nm 한 필드만 보므로
   여기도 같아야 한다 — 다르면 화면과 검색이 서로 다른 서비스가 된다.
   org·cls·inst 를 함께 보면 33건이 되어 화면(29건)과 어긋난다. nm 만 본다.
   화면에서 사용자가 필터를 끄면 274건 전부 보이는 동작은 그대로다. 검색에만 내보내지 않는 것이다. */
const GOV_AI_RE = /AI|인공지능|생성형|딥테크|디지털|데이터/i;

const govItems = govData && Array.isArray(govData.items) ? govData.items : [];
const govAiItems = govItems.filter((g) => GOV_AI_RE.test(g.nm || ""));

for (const g of govAiItems) {
  const nm = norm(g.nm);
  if (!nm) continue;
  const key = `funding|${nm}|${norm(g.org)}`;
  if (seenFunding.has(key)) continue;
  seenFunding.add(key);

  const slug = slugFor("funding", key, nm);
  const path = `funding/${slug}.html`;
  const url = `${SITE_BASE}/${path}`;

  const start = isoDate(g.bgng);
  const end = isoDate(g.end);
  const facts = [`접수마감 ${norm(g.end) || "미정"}`, norm(g.org) || null].filter(Boolean).join(" · ");
  const pageTitle = uniqueTitle(headline(nm, facts), `${nm}${facts ? " — " + facts : ""}`);
  const descBase = [
    `접수마감 ${norm(g.end) || "미정"}`,
    norm(g.org) ? `주관 ${norm(g.org)}` : null,
    norm(g.cls),
    norm(g.trgt) ? `대상 ${norm(g.trgt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const description = uniqueDesc(clip(descBase, 160), `${nm} · ${descBase}`);

  const ld =
    start || end
      ? {
          "@context": "https://schema.org",
          "@type": "Event",
          name: nm,
          description,
          url,
          ...(start ? { startDate: start } : {}),
          ...(end ? { endDate: end } : {}),
          ...(norm(g.org) ? { organizer: { "@type": "Organization", name: norm(g.org) } } : {}),
          eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
          eventStatus: "https://schema.org/EventScheduled",
          location: { "@type": "VirtualLocation", url: httpUrl(g.url) || url },
        }
      : { "@context": "https://schema.org", "@type": "WebPage", name: nm, description, url };

  const period = norm(g.bgng) && norm(g.end) ? `${norm(g.bgng)} ~ ${norm(g.end)}` : "";
  defer(
    path,
    { path, title: pageTitle, description, ogType: "website", ld },
    () => `<h1>${esc(nm)}</h1>
<p class="lede">${esc([norm(g.cls), norm(g.inst), norm(g.regin)].filter(Boolean).join(" · "))}</p>
${dl([
  ["접수 마감", g.end],
  ["접수 기간", period],
  ["주관", g.org],
  ["기관 유형", g.inst],
  ["분류", g.cls],
  ["지역", g.regin],
  ["신청 대상", g.trgt],
])}
${outbound(g.url, "신청하기 · K-Startup 공고 원문")}
<p>${esc(`${nm} 공고입니다. ${norm(g.org) ? norm(g.org) + josa(norm(g.org), "이/가") + " 주관하며 " : ""}${norm(g.end) ? "접수 마감은 " + norm(g.end) + "입니다." : "접수 일정은 공고를 확인하세요."}`)}</p>
${nextActions({ kind: "funding", selfUrl: url })}
${backNav("gov", "funding/", "지원사업 전체 보기")}`
  );
  addUrl(path, govLastmod);
  fundingList.push({ name: nm, url, deadline: norm(g.end) || "미정", host: norm(g.org), orig: httpUrl(g.url) });
}

/* ── 브리핑 ──────────────────────────────────────────────────── */

// 브리핑 content 는 시기에 따라 두 가지 형식이 섞여 있다.
//   최근: "■ 문서제목" / "[섹션]" / "• 제목 — 요약 (출처: URL) (img: URL)"
//   이전: "## 문서제목" / "### [섹션]" / "*   제목 — 요약 (출처: URL) (img: URL)"
// 둘 다 같은 결과로 만든다.
const BULLET = /^([•·*+]|-)\s+/;
const HEADING = /^(?:■|#{1,6})\s*/;
// 자체 브리핑은 "(img: URL) • 제목" 처럼 사진 표시가 글머리 앞에 온다. 글머리 판정 전에 떼어낸다.
const LEAD_IMG = /^\(img:[^\n]*?\)\s*(?=[•·*+-]\s)/;

// "• 제목 — 요약 (출처: URL) (img: URL)" → {title, summary, src}
function parseBullet(line) {
  let s = line.replace(BULLET, "");
  s = s.replace(/\s*\(img:\s*[^)]*\)\s*$/u, "");
  let src = "";
  const m = s.match(/\s*\(출처:\s*([^)]*)\)\s*$/u);
  if (m) {
    src = m[1].trim();
    s = s.slice(0, m.index);
  }
  const i = s.indexOf(" — ");
  const title = norm(i >= 0 ? s.slice(0, i) : s);
  const summary = norm(i >= 0 ? s.slice(i + 3) : "");
  return { title, summary, src: httpUrl(src) };
}

function renderBriefingBody(content) {
  const out = [];
  let open = false;
  const closeList = () => {
    if (open) {
      out.push("</ul>");
      open = false;
    }
  };
  for (const raw of String(content || "").split(/\r?\n/)) {
    const line = raw.trim().replace(LEAD_IMG, "");
    if (!line) continue;
    if (/^-{3,}$/.test(line)) continue; // 구분선
    if (HEADING.test(line)) {
      closeList();
      const sec = line.replace(HEADING, "").match(/^\[(.+)\]$/);
      // 대괄호가 붙은 것만 섹션이다. 나머지는 문서 제목 — h1 으로 이미 나갔다
      if (sec) out.push(`<h2>${esc(sec[1])}</h2>`);
      continue;
    }
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      closeList();
      out.push(`<h2>${esc(sec[1])}</h2>`);
      continue;
    }
    if (BULLET.test(line)) {
      const b = parseBullet(line);
      if (!b.title) continue;
      if (!open) {
        out.push("<ul>");
        open = true;
      }
      out.push(
        `<li><strong>${esc(b.title)}</strong>` +
          (b.summary ? `<br>${esc(b.summary)}` : "") +
          (b.src
            ? `<br><a class="src" href="${esc(b.src)}" target="_blank" rel="noopener">출처 보기</a>`
            : "") +
          `</li>`
      );
      continue;
    }
    closeList();
    out.push(`<p>${esc(line)}</p>`);
  }
  closeList();
  return out.join("\n");
}

function briefingHeadlines(content, max = 3) {
  const heads = [];
  for (const raw of String(content || "").split(/\r?\n/)) {
    const line = raw.trim().replace(LEAD_IMG, "");
    if (BULLET.test(line)) {
      const b = parseBullet(line);
      if (b.title) heads.push(b.title);
    }
    if (heads.length >= max) break;
  }
  return heads;
}

const briefingList = [];
const seenBriefing = new Set();

for (const r of REPORTS) {
  const date = isoDate(r.report_date);
  if (!date) continue;
  if (seenBriefing.has(date)) continue; // 같은 날짜가 둘이면 배열 순서상 앞선 것을 쓴다
  seenBriefing.add(date);

  const path = `briefing/${date}.html`;
  const url = `${SITE_BASE}/${path}`;
  const pageTitle = `AI 업계 브리핑 ${date}`;
  const heads = briefingHeadlines(r.content);
  const description = clip(
    `${date} 생성형 AI·바이브코딩·AI VFX 업계 소식 정리. ${heads.join(" / ")}`,
    160
  );

  const ld = {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: pageTitle,
    datePublished: date,
    dateModified: date,
    author: { "@type": "Organization", name: SITE_NAME },
    publisher: { "@type": "Organization", name: SITE_NAME },
    url,
    description,
  };

  defer(
    path,
    { path, title: pageTitle, description, ogType: "article", ld },
    () => `<h1>${esc(pageTitle)}</h1>
<p class="lede">생성형 AI·바이브코딩·AI VFX 업계에서 그날 나온 소식을 한 자리에 모았습니다.</p>
${renderBriefingBody(r.content)}
${nextActions({ kind: "briefing", selfUrl: url })}
${backNav("newsrep", "briefing/", "브리핑 전체 보기")}`
  );
  addUrl(path, pubLastmod);
  briefingList.push({ date, url, title: pageTitle });
}

briefingList.sort((a, b) => (a.date < b.date ? 1 : -1));

/* ── 다음 행동 ───────────────────────────────────────────────── */

// 검색으로 들어온 사람에게 권할 수 있는 건 "아직 접수 중인" 항목뿐이다.
// 지난 항목을 권하면 막다른 길을 하나 더 만드는 셈이다. 마감이 가까운 순으로 둔다.
const openPool = (list) =>
  list
    .map((it) => ({ ...it, iso: stillOpen(it.deadline) }))
    .filter((it) => it.iso)
    .sort((a, b) => (a.iso < b.iso ? -1 : 1));

// ongoing / ongoing-overseas 둘 다 "접수 중" 이다
const contestPool = openPool(
  contestGroups.filter((g) => g.id.startsWith("ongoing")).flatMap((g) => g.items)
);
const festivalPool = openPool(festivalList);
const fundingPool = openPool(fundingList);

const NEXT = {
  contest: {
    head: "마감이 가까운 다른 AI 공모전",
    pool: contestPool,
    href: `${SITE_BASE}/contests/#ongoing`,
    all: (n) => `지금 접수 중인 AI 공모전 ${n}건 보기`,
    hub: "AI 공모전 전체 보기",
    talk: "이 공모전 준비하시는 분들과 이야기 나누기 →",
  },
  festival: {
    head: "출품 마감이 가까운 다른 영화제",
    pool: festivalPool,
    href: `${SITE_BASE}/festivals/`,
    all: (n) => `출품 접수 중인 AI 영화제 ${n}곳 보기`,
    hub: "AI 영화제 전체 보기",
    talk: "이 영화제 출품 준비하시는 분들과 이야기 나누기 →",
  },
  funding: {
    head: "접수 마감이 가까운 다른 지원사업",
    pool: fundingPool,
    href: `${SITE_BASE}/funding/`,
    all: (n) => `모집 중인 지원사업 ${n}건 보기`,
    hub: "지원사업 전체 보기",
    talk: "이 지원사업 준비하시는 분들과 이야기 나누기 →",
  },
  briefing: {
    head: "최근 브리핑",
    pool: briefingList, // 이미 최신순 — 브리핑에는 마감이라는 개념이 없다
    href: `${SITE_BASE}/briefing/`,
    all: (n) => `AI 업계 브리핑 ${n}일치 보기`,
    hub: "AI 업계 브리핑 보기",
    talk: "AI 소식 나누는 커뮤니티 →",
  },
};

function nxCard(it, kind) {
  const title = kind === "briefing" ? it.title : it.name;
  const meta =
    kind === "briefing"
      ? `<span class="mt">${esc(it.date)}</span>`
      : `<span class="dd">${esc(ddayLabel(it.iso))}</span><span class="mt">마감 ${esc(it.iso)}</span>`;
  return `<a class="nx-card" href="${esc(it.url)}"><b>${esc(clip(title, 40))}</b>${meta}</a>`;
}

// ① 비슷한 항목 ② 마감 알림 ③ 전체 목록 ④ 커뮤니티.
// emphasis "top" = ①③만(마감 페이지 위쪽), "bottom" = ②④만, 기본 = 넷 다.
// ② 는 메일 주소를 여기서 받지 않는다 — 이 정적 페이지에는 받아줄 곳이 없어서,
//    입력칸을 놓으면 주소를 삼키고 알림은 오지 않는 약속이 된다. 홈 구독 블록으로 보낸다.
function nextActions({ kind, selfUrl, emphasis = "all" }) {
  const c = NEXT[kind];
  const rel = c.pool.filter((it) => it.url !== selfUrl).slice(0, 3);
  const n = c.pool.length;
  const out = [];

  if (emphasis !== "bottom" && rel.length)
    out.push(
      `<h2>${esc(c.head)}</h2>\n<div class="nx-grid">\n${rel.map((it) => nxCard(it, kind)).join("\n")}\n</div>`
    );
  if (emphasis !== "top")
    out.push(`<h2>마감 챙기기</h2>
<p>관심 공고를 담아 두면 '내 계획'에서 마감이 가까운 순으로 봅니다.</p>
<p><a class="go" href="${SITE_BASE}/?to=sub">담아서 마감 챙기기 →</a></p>`);
  // 접수 중인 게 하나도 없으면 "0건"을 적지 않는다 — 숫자 없이 허브로만 보낸다
  if (emphasis !== "bottom")
    out.push(`<p><a class="go sec" href="${esc(c.href)}">${esc(n ? c.all(n) : c.hub)} →</a></p>`);
  if (emphasis !== "top")
    out.push(`<p><a href="${SITE_BASE}/#board">${esc(c.talk)}</a></p>`);

  if (!out.length) return "";
  return `<section class="nx${emphasis === "top" ? " nx-top" : ""}">\n${out.join("\n")}\n</section>`;
}

// 목록이 다 모였으니 이제 항목 페이지를 찍는다
for (const d of deferred) emit(d.path, page({ ...d.meta, body: d.bodyFn() }));

/* ── 허브 ────────────────────────────────────────────────────── */

function itemListLd(name, entries) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    itemListElement: entries.map((e, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: e.url,
      name: e.name,
    })),
  };
}

function listBlock(items) {
  if (!items.length) return `<p>현재 올라온 항목이 없습니다.</p>`;
  return (
    "<ul>\n" +
    items
      .map(
        (it) =>
          `<li><a href="${esc(it.url)}">${esc(it.name)}</a><br>` +
          `<span class="src">마감 ${esc(it.deadline)}${it.host ? ` · ${esc(it.host)}` : ""}</span></li>`
      )
      .join("\n") +
    "\n</ul>"
  );
}

// 마감 임박(14일 이내) 묶음 — 검색으로 들어온 사람이 급한 것부터 보게 한다
function soonBlock(items) {
  const soon = items
    .map((it) => ({ ...it, iso: isoDate(it.deadline) }))
    .filter((it) => it.iso && dday(it.iso) >= 0 && dday(it.iso) <= 14)
    .sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0));
  if (!soon.length) return "";
  return (
    `<h2 id="soon">마감 임박 (14일 이내) ${soon.length}건</h2>\n<ul>\n` +
    soon
      .map(
        (it) =>
          `<li><a href="${esc(it.url)}">${esc(it.name)}</a><br><span class="src">${esc(ddayLabel(it.iso))} · 마감 ${esc(it.iso)}${it.host ? ` · ${esc(it.host)}` : ""}</span></li>`
      )
      .join("\n") +
    "\n</ul>\n"
  );
}

function hub({ path, spaHash, title, description, h1, lede, sections, ldName, ldEntries, lastmod }) {
  const body = `<h1>${esc(h1)}</h1>
<p class="lede">${esc(lede)}</p>
${sections}
<nav class="back">
<a href="${SITE_BASE}/#${spaHash}">AI 레이더에서 보기</a>
${/^(contests|festivals|funding)\/$/.test(path) ? `<a href="${SITE_BASE}/calendar/">마감 캘린더 구독</a>\n` : ""}<a href="${SITE_BASE}/">AI 레이더 홈</a>
</nav>`;
  emit(
    `${path}index.html`,
    page({ path, title, description, ogType: "website", ld: [itemListLd(ldName, ldEntries), { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "홈", item: `${SITE_BASE}/` }, { "@type": "ListItem", position: 2, name: ldName, item: `${SITE_BASE}/${path}` }] }], body })
  );
  addUrl(path, lastmod, "0.9"); // 허브는 개별 항목보다 위
}

// 공모전 허브
{
  const all = contestGroups.flatMap((g) => g.items);
  const sections = soonBlock(contestGroups.filter((g) => g.id.startsWith("ongoing")).flatMap((g) => g.items)) + contestGroups
    .map((g) => `<h2 id="${esc(g.id)}">${esc(g.label)} (${g.items.length}건)</h2>\n${listBlock(g.items)}`)
    .join("\n");
  hub({
    path: "contests/",
    spaHash: "contests",
    title: `AI 영상 공모전 모음 — 국내·해외 ${all.length}건`,
    description: clip(
      `국내외 AI 영상·생성형 AI 공모전 ${all.length}건을 마감일과 주최 기준으로 모았습니다. 진행중·결과 대기 상태를 함께 확인하세요.`,
      160
    ),
    h1: "AI 영상 공모전 모음",
    lede: `국내외 생성형 AI·AI 영상 공모전 ${all.length}건입니다. 마감일과 주최를 확인하고 원문으로 바로 넘어갈 수 있습니다.`,
    sections,
    ldName: "AI 영상 공모전 모음",
    ldEntries: all,
    lastmod: contestsData ? dateOf(contestsData.generated_at) : today,
  });
}

// 영화제 허브
hub({
  path: "festivals/",
  spaHash: "festivals",
  title: `AI 영화제·페스티벌 ${festivalList.length}곳 출품 정보`,
  description: clip(
    `AI 영화제·페스티벌 ${festivalList.length}곳의 출품 마감과 주최, 개최지를 한눈에 정리했습니다.`,
    160
  ),
  h1: "AI 영화제·페스티벌",
  lede: `AI 영화·영상을 받는 영화제와 페스티벌 ${festivalList.length}곳입니다. 출품 마감과 개최지를 확인하세요.`,
  sections: soonBlock(festivalList) + listBlock(festivalList),
  ldName: "AI 영화제·페스티벌",
  ldEntries: festivalList,
  lastmod: pubLastmod,
});

// 지원사업 허브
hub({
  path: "funding/",
  spaHash: "gov",
  title: `정부 지원사업 공고 ${fundingList.length}건 — 접수 마감순`,
  description: clip(
    `창업·사업화·교육 등 정부 지원사업 공고 ${fundingList.length}건의 접수 마감과 주관 기관을 정리했습니다.`,
    160
  ),
  h1: "정부 지원사업 공고",
  lede: `창업·사업화·R&D·교육 등 모집 중인 지원사업 공고 ${fundingList.length}건입니다. 접수 마감과 주관 기관을 확인하세요.`,
  sections: soonBlock(fundingList) + listBlock(fundingList),
  ldName: "정부 지원사업 공고",
  ldEntries: fundingList,
  lastmod: govLastmod,
});

// 브리핑 허브
{
  const entries = briefingList.map((b) => ({ name: b.title, url: b.url }));
  const listing = briefingList.length
    ? "<ul>\n" +
      briefingList
        .map((b) => `<li><a href="${esc(b.url)}">${esc(b.title)}</a></li>`)
        .join("\n") +
      "\n</ul>"
    : "<p>아직 올라온 브리핑이 없습니다.</p>";
  hub({
    path: "briefing/",
    spaHash: "newsrep",
    title: `AI 업계 브리핑 아카이브 — ${briefingList.length}일치`,
    description: clip(
      `생성형 AI·바이브코딩·AI VFX 업계 일일 브리핑 ${briefingList.length}일치 아카이브입니다. 날짜별로 그날의 주요 소식을 정리했습니다.`,
      160
    ),
    h1: "AI 업계 브리핑 아카이브",
    lede: "생성형 AI·바이브코딩·AI VFX 업계 소식을 날짜별로 정리한 브리핑입니다.",
    sections: listing,
    ldName: "AI 업계 브리핑 아카이브",
    ldEntries: entries,
    lastmod: pubLastmod,
  });
}

/* ── AI 도구·순위·레시피·구독료·비교·대안·용도별·변경기록·주간·소개·RSS·llms ─────────── */

const U = (p) => `${SITE_BASE}/${p}`;
const xe = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const toolsData = loadJson("data/tools.json");
const rankData = loadJson("data/rankings.json");
const recipeData = loadJson("data/recipes.json");
const changesData = loadJson("data/tools-changes.json");
const TOOLS = toolsData && Array.isArray(toolsData.tools) ? toolsData.tools.filter((t) => t && t.id && t.name) : [];
const toolById = new Map(TOOLS.map((t) => [t.id, t]));
const RECIPES = recipeData && Array.isArray(recipeData.recipes) ? recipeData.recipes : [];
const BOARDS = rankData && Array.isArray(rankData.boards) ? rankData.boards : [];
const CHANGES = changesData && Array.isArray(changesData.changes) ? changesData.changes : [];
const toolsStamp = toolsData ? dateOf(toolsData.updatedAt) : today;
const NEED = "확인 필요";

const CATS = {
  "대화·검색": {
    slug: "chat", label: "대화·검색", noun: "대화형 AI",
    intro: "질문에 답하고 자료를 찾고 글과 코드의 초안을 함께 만드는 대화형 AI 도구입니다. 같은 질문도 도구마다 답을 내는 방식과 출처를 보여 주는 방식이 달라서, 한두 가지는 직접 써 보고 고르는 편이 좋습니다.",
    tips: ["자주 하는 일이 검색에 가까운지 글 작성에 가까운지 먼저 정하세요.", "무료 사용 한도가 도구마다 다릅니다. 하루에 쓰는 횟수와 견주어 보세요.", "회사 자료를 넣기 전에는 입력 내용이 학습에 쓰이는지 약관을 확인하세요."],
  },
  "글쓰기·문서": {
    slug: "writing", label: "글쓰기·문서", noun: "글쓰기·문서 AI",
    intro: "문서 작성, 요약, 번역, 발표 자료 만들기처럼 글과 문서 일을 덜어 주는 도구입니다. 결과물이 곧바로 제출용이 되는 경우는 드물어서 초안을 빠르게 얻는 용도로 쓰면 효과가 큽니다.",
    tips: ["문서 형식(슬라이드, 노트, 번역 등)에 맞는 전용 도구가 범용 도구보다 편할 때가 많습니다.", "한국어 문장이 자연스러운지 짧은 글로 먼저 시험해 보세요.", "무료 플랜에서 내보내기·저장에 제한이 있는지 확인하세요."],
  },
  "이미지": {
    slug: "image", label: "이미지", noun: "이미지 AI",
    intro: "글 설명이나 참고 사진으로 이미지를 만들고 다듬는 도구입니다. 같은 문장을 넣어도 그림체와 글자 표현, 상업 이용 조건이 크게 다릅니다.",
    tips: ["그림 스타일(사진, 일러스트, 로고 등)에 강한 도구가 따로 있습니다.", "결과물을 광고·상품에 쓸 계획이라면 상업적 이용 조건을 확인하세요.", "무료 크레딧은 보통 하루·월 단위로 정해져 있습니다. 시험 생성이 몇 장인지 가늠해 보세요."],
  },
  "영상": {
    slug: "video", label: "영상", noun: "영상 AI",
    intro: "글이나 이미지로 영상을 만들거나, 자막·편집·아바타 영상처럼 영상 작업을 돕는 도구입니다. 생성형 영상은 길이와 해상도마다 크레딧이 빠르게 줄어드는 편이라 요금 구조를 먼저 보는 것이 좋습니다.",
    tips: ["영상을 새로 만드는 도구인지, 이미 있는 영상을 편집하는 도구인지 구분하세요.", "생성 길이·해상도별 크레딧 소모량을 확인하세요.", "공모전·광고에 쓸 영상이라면 사용 조건과 워터마크 여부를 먼저 보세요."],
  },
  "음성·음악": {
    slug: "audio", label: "음성·음악", noun: "음성·음악 AI",
    intro: "음성 합성, 더빙, 받아쓰기, 음악 생성처럼 소리를 다루는 도구입니다. 한국어 발음과 억양이 도구마다 차이가 커서 짧은 문장으로 들어 보고 고르는 것을 권합니다.",
    tips: ["내레이션이 목적인지 음악이 목적인지에 따라 쓸 도구가 갈립니다.", "한국어 지원 여부와 목소리 종류를 확인하세요.", "생성한 음원·음성의 상업적 이용 가능 범위를 약관에서 확인하세요."],
  },
  "코딩·앱 제작": {
    slug: "coding", label: "코딩·앱 제작", noun: "코딩 AI",
    intro: "코드 작성을 돕거나 말로 설명해 앱·웹페이지를 만들어 주는 도구입니다. 개발 경험이 있는 사람을 돕는 도구와, 코딩 없이 결과물을 만드는 도구로 나뉩니다.",
    tips: ["내 작업 방식(에디터 안, 터미널, 웹 화면)에 맞는 형태인지 보세요.", "무료 한도가 요청 횟수인지 크레딧인지에 따라 체감이 크게 다릅니다.", "만든 결과물을 직접 내려받거나 배포할 수 있는지 확인하세요."],
  },
  "업무 자동화": {
    slug: "automation", label: "업무 자동화", noun: "업무 자동화 AI",
    intro: "여러 서비스를 연결해 반복 업무를 자동으로 처리하게 하는 도구입니다. 연결할 수 있는 서비스 목록과 무료 실행 횟수가 선택의 핵심입니다.",
    tips: ["내가 쓰는 서비스를 연결할 수 있는지 먼저 확인하세요.", "무료 플랜의 월 실행 횟수와 자동화 개수 제한을 보세요.", "처음에는 한 가지 반복 업무만 자동화해 보며 감을 잡는 것이 안전합니다."],
  },
  "로컬 AI": {
    slug: "local", label: "로컬 AI", noun: "로컬 AI",
    intro: "내 컴퓨터에 설치해 인터넷 없이도 돌리는 AI 도구와 공개 모델입니다. 입력한 내용이 밖으로 나가지 않고 사용량 제한이 없는 대신, 컴퓨터 사양(특히 그래픽카드 메모리)이 쓸 수 있는 모델의 크기를 정합니다.",
    tips: ["내 그래픽카드 메모리와 저장 공간으로 돌릴 수 있는 모델 크기부터 확인하세요.", "모델마다 라이선스가 달라 상업적으로 쓸 수 있는지 공식 페이지에서 확인하세요.", "처음에는 설치가 쉬운 앱형 도구로 시작하고, 익숙해지면 세부 설정이 많은 도구로 옮기세요."],
  },
  "게임": {
    slug: "game", label: "게임", noun: "게임 제작 AI",
    intro: "게임 만들기, 게임용 그림·3D 모델 같은 에셋 생성, 캐릭터 목소리처럼 게임 제작 일을 돕는 도구입니다. 말로 설명해 게임을 만드는 도구와 기존 게임 엔진이나 제작 과정에 붙여 쓰는 도구는 필요한 지식과 결과물의 범위가 다릅니다.",
    tips: ["게임 자체를 만들 도구인지, 그림·3D·목소리 같은 에셋을 만들 도구인지 먼저 정하세요.", "쓰고 있는 게임 엔진(Unity, Unreal, Roblox 등)에서 결과물을 가져다 쓸 수 있는지 확인하세요.", "만든 게임이나 에셋을 상업적으로 배포할 수 있는지 약관에서 확인하세요."],
  },
};
const catOf = (t) => CATS[t.category] || { slug: "etc", label: t.category || "기타", noun: "AI 도구", intro: "", tips: [] };
const CAT_LIST = Object.values(CATS);
// 분야 이름이 "AI" 로 끝나면(로컬 AI) 뒤에 "AI 도구"를 붙이지 않는다
const catTools = (c) => `${c.label}${/AI$/.test(c.label) ? "" : " AI"} 도구`;
const toolsOfCat = (c) => TOOLS.filter((t) => t.category === c);
const isHubCat = (c) => CATS[c];

const toolPath = (id) => `tools/${id}/`;
const isEmpty = (v) => v === null || v === undefined || norm(v) === "";
const freeLabel = (t) => (t.freeStart === true ? "가능" : t.freeStart === false ? "불가" : NEED);
const freeCond = (t) => norm(t.freeNote) || (t.freeStart === false ? "—" : NEED);
const priceLabel = (t) => norm(t.price) || NEED;
const koLabel = (t) => (t.koreanUI === true ? "지원" : t.koreanUI === false ? "미지원" : NEED);
const checkedOf = (t) => norm(t.checkedAt) || toolsStamp;
const srcUrl = (t) => httpUrl(t.source);
const ownTag = (t) => (t.own ? ` <span class="chips"><li class="own">운영사 서비스</li></span>` : "");

const hasLogo = new Map();
function logo(t, cls = "sm") {
  if (!hasLogo.has(t.id)) hasLogo.set(t.id, existsSync(join(ROOT, "assets", "logos", `${t.id}.png`)));
  if (hasLogo.get(t.id))
    return `<img class="lg ${cls}" src="${U(`assets/logos/${t.id}.png`)}" alt="${esc(t.name)} 로고" width="56" height="56" loading="lazy">`;
  return `<span class="lg ${cls} ph" aria-hidden="true">${esc(Array.from(t.name)[0] || "?")}</span>`;
}
const toolA = (t) => `<a href="${U(toolPath(t.id))}">${esc(t.name)}</a>`;

function toolMeta(t) {
  const parts = [];
  if (t.freeStart === true) parts.push("무료 시작 가능" + (norm(t.freeNote) ? `(${norm(t.freeNote)})` : ""));
  if (norm(t.price)) parts.push(`유료 ${norm(t.price)}`);
  if (t.koreanUI === true) parts.push("한국어 화면");
  return parts.length ? parts.join(" · ") : `요금·무료 조건 ${NEED}`;
}
function cardList(list) {
  if (!list.length) return `<p>해당하는 도구가 없습니다.</p>`;
  return `<ul class="cards">\n${list
    .map(
      (t) =>
        `<li><a class="card" href="${U(toolPath(t.id))}">${logo(t)}<span><b>${esc(t.name)}${t.own ? ' <span class="src">· 운영사 서비스</span>' : ""}</b><span class="ds">${esc(norm(t.desc))}</span><span class="mt">${esc(toolMeta(t))}</span></span></a></li>`
    )
    .join("\n")}\n</ul>`;
}
function toolTable(list, { cat = false, caption = "" } = {}) {
  const head = ["도구", ...(cat ? ["분야"] : []), "무료 시작", "무료 조건", "가장 싼 유료 요금", "한국어 화면", "확인일"];
  const rows = list.map(
    (t) =>
      `<tr><td><span class="tn">${logo(t)}<span>${toolA(t)}${t.own ? '<br><span class="src">운영사 서비스</span>' : ""}</span></span></td>` +
      (cat ? `<td>${esc(catOf(t).label)}</td>` : "") +
      `<td class="n">${esc(freeLabel(t))}</td><td>${esc(freeCond(t))}</td><td>${esc(priceLabel(t))}</td><td class="n">${esc(koLabel(t))}</td><td class="n">${esc(checkedOf(t))}</td></tr>`
  );
  return `<div class="tw"><table>${caption ? `<caption class="src" style="text-align:left;padding:.5rem .8rem">${esc(caption)}</caption>` : ""}<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>\n${rows.join("\n")}\n</tbody></table></div>`;
}

const crumbHtml = (list) =>
  `<p class="crumb"><a href="${SITE_BASE}/">홈</a>${list
    .map(([n, p], i) => ` › ${p && i < list.length - 1 ? `<a href="${U(p)}">${esc(n)}</a>` : esc(n)}`)
    .join("")}</p>`;
const crumbLd = (list) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [["홈", ""], ...list].map(([n, p], i) => ({
    "@type": "ListItem", position: i + 1, name: n, item: U(p),
  })),
});
const stampLine = (date, srcHtml) =>
  `<p class="src">확인일 ${esc(date)} · 출처: ${srcHtml}</p>`;

// 새 정적 페이지 공통 발행. crumbs = [[이름, 경로], ...] (마지막이 현재 페이지)
function emitPage({ path, title, description, ld, body, lastmod, priority = "0.6", ogType = "website", crumbs }) {
  const t = uniqueTitle(title, title);
  const d = uniqueDesc(clip(description, 160), description);
  const lds = [...(Array.isArray(ld) ? ld : ld ? [ld] : []), crumbLd(crumbs.map(([n, p], i) => [n, i === crumbs.length - 1 ? path : p]))];
  emit(`${path}index.html`, page({ path, title: t, description: d, ogType, ld: lds, body: crumbHtml(crumbs) + body }));
  addUrl(path, lastmod || today, priority);
}
const itemListOf = (name, entries) => itemListLd(name, entries);

/* ── 쌍·대안·용도 정의 ── */

const ALT_IDS = ["chatgpt", "claude", "gemini", "perplexity", "midjourney", "runway", "kling", "suno", "elevenlabs", "cursor", "github-copilot", "notion", "canva", "capcut", "vrew"];
const PAIRS = [
  ["chatgpt", "claude"], ["chatgpt", "gemini"], ["claude", "gemini"], ["chatgpt", "perplexity"],
  ["midjourney", "ideogram"], ["runway", "kling"], ["kling", "luma"], ["suno", "udio"],
  ["elevenlabs", "typecast"], ["cursor", "github-copilot"], ["cursor", "claude-code"], ["lovable", "v0"],
  ["vrew", "capcut"], ["notion", "gamma"], ["zapier", "make"],
];
const isConfirmed = (t) => !!srcUrl(t) && (t.priceMonthly != null || t.freeStart != null);
const cmpPairs = [];
const skippedPairs = [];
for (const [a, b] of PAIRS) {
  const A = toolById.get(a), B = toolById.get(b);
  if (!A || !B) { skippedPairs.push(`${a}-vs-${b} (도구 없음)`); continue; }
  if (!isConfirmed(A) || !isConfirmed(B)) {
    skippedPairs.push(`${a}-vs-${b} (확인 부족: ${[!isConfirmed(A) ? a : "", !isConfirmed(B) ? b : ""].filter(Boolean).join(", ")})`);
    continue;
  }
  cmpPairs.push({ a: A, b: B, path: `compare/${a}-vs-${b}/` });
}
const pairsOf = (id) => cmpPairs.filter((p) => p.a.id === id || p.b.id === id);
const altOf = (t) => {
  if (!ALT_IDS.includes(t.id)) return null;
  const same = TOOLS.filter((x) => x.category === t.category && x.id !== t.id);
  const extra = (t.category === "이미지" ? TOOLS.filter((x) => x.own && x.id !== t.id) : []);
  return [...same, ...extra];
};

const PROFILES = [
  { slug: "students", label: "학생", cats: ["대화·검색", "글쓰기·문서", "음성·음악"], recipes: ["meeting-todo", "narration-video"],
    intro: "리포트 자료 조사, 글 다듬기, 강의 받아쓰기와 요약처럼 공부와 과제에 자주 쓰는 AI 도구입니다." },
  { slug: "office", label: "직장인", cats: ["글쓰기·문서", "대화·검색", "업무 자동화"], recipes: ["meeting-todo", "landing-page"],
    intro: "보고서·발표 자료 정리, 자료 검색, 반복 업무 자동화처럼 사무 업무에 쓰기 좋은 AI 도구입니다." },
  { slug: "creators", label: "영상 크리에이터", cats: ["영상", "이미지", "음성·음악"], recipes: ["shorts-30min", "contest-entry", "narration-video"],
    intro: "쇼츠·영상 제작에 필요한 영상 생성·편집, 이미지, 음성·음악 도구입니다." },
  { slug: "small-business", label: "소상공인", cats: ["이미지", "글쓰기·문서", "대화·검색"], recipes: ["cafe-promo", "landing-page"],
    intro: "가게 홍보 이미지, 안내 문구, 간단한 소개 페이지처럼 혼자서 홍보를 해결할 때 쓰기 좋은 AI 도구입니다." },
];
// 규칙: 선택한 분야마다 무료 시작이 확인된(freeStart===true) 도구만 보고, 한국어 화면이 확인된 도구를 앞에,
//       나머지는 데이터 순서로 분야당 3개까지 → 합계 9개 이하. 6개에 못 미치면 같은 분야에서 더 채운다.
function pickForProfile(pf) {
  const picked = [];
  const pools = pf.cats.map((c) => toolsOfCat(c).filter((t) => t.freeStart === true).sort((x, y) => (y.koreanUI === true) - (x.koreanUI === true)));
  pools.forEach((pool) => picked.push(...pool.slice(0, 3)));
  for (let r = 3; picked.length < 6 && r < 8; r++) pools.forEach((pool) => { if (pool[r] && picked.length < 6) picked.push(pool[r]); });
  return picked.slice(0, 9);
}

/* ── 문장 만들기 ── */

const variant = (id, n) => parseInt(hash6(id), 16) % n;
const trimDot = (s) => norm(s).replace(/[.。]+$/, "");

function toolMetaText(t) {
  const c = catOf(t);
  const d = trimDot(t.desc);
  const facts = [];
  facts.push(t.freeStart === true ? "무료 시작 가능" : t.freeStart === false ? "무료 시작 불가" : "무료 시작 여부 확인 필요");
  facts.push(norm(t.price) ? `가장 싼 유료 ${norm(t.price)}` : "유료 요금 확인 필요");
  if (t.koreanUI === true) facts.push("한국어 화면 지원");
  const v = variant(t.id, 3);
  const nm = t.name;
  let title, desc;
  if (v === 0) {
    title = `${nm} 요금·무료 조건 정리 — ${catTools(c)}`;
    desc = `${nm} — ${d}. ${facts.join(" · ")}. 확인일 ${checkedOf(t)}.`;
  } else if (v === 1) {
    title = `${nm} 한눈에 보기 — 요금·한국어 지원·비슷한 도구`;
    desc = `${c.label} 분야 AI 도구 ${nm}. ${d}. ${facts.join(", ")}. 비슷한 도구와 조합 레시피도 함께 봅니다.`;
  } else {
    title = `${nm}, ${clip(d, 22)}`;
    desc = `${d}. ${nm}의 무료 시작 여부와 가장 싼 유료 요금, 한국어 화면 지원을 확인일과 함께 정리했습니다. ${facts.slice(0, 2).join(" · ")}.`;
  }
  return { title, description: desc };
}

const recipesOfTool = (id) => RECIPES.filter((r) => (r.steps || []).some((s) => s.tool === id));
const FIELD_LABEL = { price: "가장 싼 유료 요금", priceMonthly: "월 요금(숫자)", freeStart: "무료 시작", freeNote: "무료 조건", koreanUI: "한국어 화면", tool: "도구" };
function fmtVal(field, v) {
  if (v === null || v === undefined || v === "") return NEED;
  if (field === "freeStart") return v === true ? "가능" : v === false ? "불가" : NEED;
  if (field === "koreanUI") return v === true ? "지원" : v === false ? "미지원" : NEED;
  return String(v);
}
function changeText(c) {
  if (c.type === "added") return "도구 목록에 추가";
  if (c.type === "removed") return "도구 목록에서 삭제";
  if (c.type === "verified") return `${FIELD_LABEL[c.field] || c.field}: ${NEED} → ${fmtVal(c.field, c.after)} (값 확인)`;
  return `${FIELD_LABEL[c.field] || c.field}: ${fmtVal(c.field, c.before)} → ${fmtVal(c.field, c.after)}`;
}

function faqFor(t, similar) {
  const d = checkedOf(t);
  const out = [];
  out.push({
    q: `${t.name}, 무료로 쓸 수 있나요?`,
    a: t.freeStart === true ? `네, 무료로 시작할 수 있습니다.${norm(t.freeNote) ? ` 무료 조건: ${norm(t.freeNote)}.` : ""} (확인일 ${d})` : t.freeStart === false ? `무료로 시작하는 방식은 제공하지 않는 것으로 확인됩니다. (확인일 ${d})` : `무료 시작 여부는 아직 확인되지 않았습니다(${NEED}). 공식 사이트에서 확인해 주세요.`,
    ok: t.freeStart !== null && t.freeStart !== undefined,
  });
  out.push({
    q: `${t.name}, 한국어로 쓸 수 있나요?`,
    a: t.koreanUI === true ? `네, 한국어 화면을 지원하는 것으로 확인됩니다. (확인일 ${d})` : t.koreanUI === false ? `한국어 화면은 지원하지 않는 것으로 확인됩니다. (확인일 ${d})` : `한국어 화면 지원 여부는 아직 확인되지 않았습니다(${NEED}).`,
    ok: t.koreanUI !== null && t.koreanUI !== undefined,
  });
  out.push({
    q: `${t.name} 요금은 얼마인가요?`,
    a: norm(t.price) ? `가장 싼 유료 요금은 ${norm(t.price)}입니다. (확인일 ${d}) 요금은 바뀔 수 있으니 공식 요금 페이지에서 다시 확인하세요.` : `유료 요금은 아직 확인되지 않았습니다(${NEED}). 공식 사이트에서 확인해 주세요.`,
    ok: !!norm(t.price),
  });
  out.push({
    q: `${t.name}, 비슷한 도구는 무엇인가요?`,
    a: `같은 ${catOf(t).label} 분야에서는 ${similar.slice(0, 4).map((x) => x.name).join(", ")} 등이 있습니다.`,
    ok: similar.length > 0,
  });
  return out;
}

/* ── 도구 상세 ── */

function emitToolPage(t, idx) {
  const c = catOf(t);
  const cList = toolsOfCat(t.category);
  const i = cList.findIndex((x) => x.id === t.id);
  const similar = [];
  for (let k = 1; similar.length < 6 && k < cList.length; k++) similar.push(cList[(i + k) % cList.length]);
  const recs = recipesOfTool(t.id);
  const meta = toolMetaText(t);
  const path = toolPath(t.id);
  const url = U(path);
  const official = httpUrl(t.url);
  const src = srcUrl(t);
  const faq = faqFor(t, similar);
  const d = checkedOf(t);
  const myChanges = CHANGES.filter((x) => x.id === t.id).slice(0, 10);
  const pairs = pairsOf(t.id);
  const alt = altOf(t);

  const sum = [
    `${t.name}: ${trimDot(t.desc)} (${c.label} 분야).`,
    t.freeStart === true ? `무료로 시작할 수 있습니다${norm(t.freeNote) ? `(${norm(t.freeNote)})` : ""}.` : t.freeStart === false ? "무료로 시작하는 방식은 아닙니다." : `무료 시작 여부는 ${NEED}입니다.`,
    norm(t.price) ? `가장 싼 유료 요금은 ${norm(t.price)}입니다.` : `유료 요금은 ${NEED}입니다.`,
    `확인일 ${d}.`,
  ].join(" ");

  const ld = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: t.name,
    description: trimDot(t.desc) + ".",
    applicationCategory: { chat: "UtilitiesApplication", writing: "BusinessApplication", image: "MultimediaApplication", video: "MultimediaApplication", audio: "MultimediaApplication", coding: "DeveloperApplication", automation: "BusinessApplication" }[c.slug] || "UtilitiesApplication",
    ...(official ? { url: official } : {}),
    mainEntityOfPage: url,
    ...(t.priceMonthly != null && t.priceCurrency
      ? { offers: { "@type": "Offer", price: String(t.priceMonthly), priceCurrency: t.priceCurrency, description: `가장 싼 유료 요금 (${norm(t.price)})` } }
      : {}),
  };
  const faqOk = faq.filter((f) => f.ok);
  const faqLd = faqOk.length
    ? { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqOk.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }
    : null;

  const body = `<div class="th">${logo(t, "")}<h1>${esc(t.name)}</h1></div>
<ul class="chips"><li>${esc(c.label)}</li>${t.own ? '<li class="own">운영사 서비스</li>' : ""}${t.soon ? "<li>준비 중</li>" : ""}</ul>
<p class="sum">${esc(sum)}</p>
${dl([
  ["분야", c.label],
  ["설명", norm(t.desc)],
  ["무료 시작", freeLabel(t)],
  ["무료 조건", freeCond(t)],
  ["가장 싼 유료 요금", priceLabel(t)],
  ["한국어 화면", koLabel(t)],
  ["확인일", d],
])}
${official ? `<p><a class="go" href="${esc(official)}" target="_blank" rel="nofollow noopener">공식 사이트 열기 →</a><a class="go sec" href="${SITE_BASE}/#subs">내 구독에 담기</a><a class="go sec" href="${SITE_BASE}/#tools?compare=${esc(t.id)}">다른 도구와 비교</a></p>` : `<p><a class="go sec" href="${SITE_BASE}/#subs">내 구독에 담기</a><a class="go sec" href="${SITE_BASE}/#tools?compare=${esc(t.id)}">다른 도구와 비교</a></p>`}
<p class="src">확인일 ${esc(d)} · 출처: ${src ? `<a href="${esc(src)}" target="_blank" rel="nofollow noopener">요금·무료 조건 확인 페이지</a>` : t.soon ? "운영사 자료(서비스 준비 중)" : `${NEED}(출처 미등록)`}${t.own ? " · 이 도구는 AI 레이더 운영사가 만든 서비스입니다." : ""}</p>
<h2>${esc(c.label)} 분야에서 이 도구를 볼 때</h2>
<p>${esc(c.intro)}</p>
<ul>${c.tips.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
<h2>비슷한 도구</h2>
${cardList(similar)}
<p><a href="${U(`tools/category/${c.slug}/`)}">${esc(c.label)} 분야 도구 ${cList.length}개 모두 보기</a>${alt ? ` · <a href="${U(`tools/${t.id}/alternatives/`)}">${esc(t.name)} 대신 쓸 수 있는 도구</a>` : ""}</p>
${pairs.length ? `<h2>1:1 비교</h2><ul>${pairs.map((p) => `<li><a href="${U(p.path)}">${esc(p.a.name)} vs ${esc(p.b.name)}</a></li>`).join("")}</ul>` : ""}
<h2>이 도구가 들어간 조합 레시피</h2>
${recs.length ? `<ul>${recs.map((r) => `<li><a href="${U(`recipes/${r.id}/`)}">${esc(r.title)}</a><br><span class="src">${esc(r.who)} · ${esc(r.time)}</span></li>`).join("")}</ul>` : `<p>이 도구가 들어간 조합 레시피는 아직 없습니다. <a href="${U("recipes/")}">전체 레시피 보기</a></p>`}
<h2>자주 묻는 질문</h2>
${faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join("\n")}
<h2>변경 기록</h2>
${myChanges.length ? `<ul>${myChanges.map((x) => `<li><span class="src">${esc(x.date)}</span> ${esc(changeText(x))}</li>`).join("")}</ul>` : `<p>아직 기록된 변경이 없습니다.</p>`}
<p><a href="${U("tools/changes/")}">전체 변경 기록 보기</a></p>
<nav class="back">
<a href="${U("tools/")}">AI 도구 전체</a>
<a href="${SITE_BASE}/#tools">AI 레이더에서 보기</a>
<a href="${U("subscriptions/")}">구독료 계산기</a>
</nav>`;

  emitPage({
    path, title: meta.title, description: meta.description, ld: [ld, ...(faqLd ? [faqLd] : [])], body,
    lastmod: d, priority: "0.6", crumbs: [["AI 도구", "tools/"], [c.label, `tools/category/${c.slug}/`], [t.name, path]],
  });
}

/* ── 허브·분야·무료·한국어 ── */

function emitToolHubs() {
  const entries = (list) => list.map((t) => ({ name: t.name, url: U(toolPath(t.id)) }));
  const free = TOOLS.filter((t) => t.freeStart === true);
  const ko = TOOLS.filter((t) => t.koreanUI === true);
  // 허브
  emitPage({
    path: "tools/", title: `AI 도구 ${TOOLS.length}개 모음 — 분야별 요금·무료 조건`,
    description: `대화·글쓰기·이미지·영상·음성·코딩·업무 자동화·게임 AI 도구 ${TOOLS.length}개를 분야별로 모았습니다. 무료 시작 여부, 가장 싼 유료 요금, 한국어 화면 지원을 확인일과 함께 봅니다.`,
    ld: itemListOf("AI 도구 모음", entries(TOOLS)),
    lastmod: toolsStamp, priority: "0.9", crumbs: [["AI 도구", "tools/"]],
    body: `<h1>AI 도구 ${TOOLS.length}개 모음</h1>
<p class="sum">분야별로 AI 도구를 모아 무료로 시작할 수 있는지, 가장 싼 유료 요금이 얼마인지, 한국어 화면이 있는지를 확인일과 함께 정리했습니다. 확인되지 않은 값은 「${NEED}」로 표시합니다.</p>
<p><a class="go" href="${SITE_BASE}/#tools">AI 레이더에서 골라 보기 →</a><a class="go sec" href="${U("tools/free/")}">무료로 시작 (${free.length})</a><a class="go sec" href="${U("tools/korean/")}">한국어 화면 (${ko.length})</a></p>
<p class="src">확인일 ${esc(toolsStamp)} · 출처: 각 도구 상세 페이지에 적은 공식 요금 페이지</p>
${CAT_LIST.map((c) => {
  const list = toolsOfCat(Object.keys(CATS).find((k) => CATS[k] === c));
  return `<h2 id="${c.slug}">${esc(c.label)} (${list.length}개)</h2>\n<p>${esc(c.intro)}</p>\n${cardList(list)}\n<p><a href="${U(`tools/category/${c.slug}/`)}">${esc(c.label)} 분야만 모아 보기</a></p>`;
}).join("\n")}
<h2>모아 보기</h2>
<ul><li><a href="${U("tools/free/")}">무료로 시작할 수 있는 AI 도구</a></li><li><a href="${U("tools/korean/")}">한국어 화면을 지원하는 AI 도구</a></li><li><a href="${U("tools/changes/")}">요금·무료 조건 변경 기록</a></li><li><a href="${U("compare/")}">AI 도구 1:1 비교</a></li>${PROFILES.map((p) => `<li><a href="${U(`tools/for/${p.slug}/`)}">${esc(p.label)}에게 맞는 AI 도구</a></li>`).join("")}<li><a href="${U("ranking/")}">AI 순위</a></li><li><a href="${U("recipes/")}">AI 조합 레시피</a></li></ul>`,
  });
  // 분야
  for (const [name, c] of Object.entries(CATS)) {
    const list = toolsOfCat(name);
    const nf = list.filter((t) => t.freeStart === true).length;
    emitPage({
      path: `tools/category/${c.slug}/`, title: `${catTools(c)} ${list.length}개 — 무료 시작·요금 비교`,
      description: `${c.label} 분야 AI 도구 ${list.length}개 중 무료로 시작할 수 있는 것은 확인된 기준 ${nf}개입니다. 가장 싼 유료 요금과 한국어 화면 지원 여부를 표로 견줍니다.`,
      ld: itemListOf(`${catTools(c)}`, entries(list)), lastmod: toolsStamp, priority: "0.7",
      crumbs: [["AI 도구", "tools/"], [c.label, `tools/category/${c.slug}/`]],
      body: `<h1>${esc(catTools(c))} ${list.length}개</h1>
<p class="sum">${esc(c.intro)}</p>
<ul>${c.tips.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
<h2>요금·무료 조건 표</h2>
${toolTable(list)}
<h2>도구 소개</h2>
${cardList(list)}
${stampLine(toolsStamp, "각 도구 상세 페이지의 공식 요금 페이지")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${SITE_BASE}/#tools">AI 레이더에서 보기</a></nav>`,
    });
  }
  // 무료 / 한국어
  emitPage({
    path: "tools/free/", title: `무료로 시작할 수 있는 AI 도구 ${free.length}개 모음`,
    description: `무료로 시작할 수 있다고 확인된 AI 도구 ${free.length}개를 분야별로 모았습니다. 무료 조건(크레딧·기간·한도)과 유료 전환 시 가장 싼 요금을 함께 적었습니다.`,
    ld: itemListOf("무료로 시작할 수 있는 AI 도구", entries(free)), lastmod: toolsStamp, priority: "0.8",
    crumbs: [["AI 도구", "tools/"], ["무료로 시작", "tools/free/"]],
    body: `<h1>무료로 시작할 수 있는 AI 도구 ${free.length}개</h1>
<p class="sum">무료 시작이 확인된 도구만 실었습니다. 확인되지 않은 도구(${TOOLS.length - free.length}개)는 이 목록에서 제외했으니, 빠졌다고 해서 무료가 없다는 뜻은 아닙니다. 무료 조건은 수시로 바뀝니다.</p>
${CAT_LIST.map((c) => {
  const list = free.filter((t) => catOf(t) === c);
  return list.length ? `<h2>${esc(c.label)} (${list.length})</h2>\n${toolTable(list)}` : "";
}).join("\n")}
${stampLine(toolsStamp, "각 도구 상세 페이지의 공식 요금 페이지")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${U("tools/korean/")}">한국어 화면 도구</a></nav>`,
  });
  emitPage({
    path: "tools/korean/", title: `한국어 화면을 지원하는 AI 도구 ${ko.length}개`,
    description: `한국어 화면을 지원한다고 확인된 AI 도구 ${ko.length}개입니다. 영어가 부담스러운 분을 위해 무료 시작 여부와 가장 싼 유료 요금을 함께 정리했습니다.`,
    ld: itemListOf("한국어 화면을 지원하는 AI 도구", entries(ko)), lastmod: toolsStamp, priority: "0.8",
    crumbs: [["AI 도구", "tools/"], ["한국어 화면", "tools/korean/"]],
    body: `<h1>한국어 화면을 지원하는 AI 도구 ${ko.length}개</h1>
<p class="sum">한국어 화면 지원이 확인된 도구만 실었습니다. 확인되지 않은 도구는 제외했으며, 영어 화면 도구도 한국어 입력은 대부분 가능합니다. 지원 여부는 상세 페이지에서 확인일과 함께 봅니다.</p>
${toolTable(ko, { cat: true })}
${stampLine(toolsStamp, "각 도구 상세 페이지의 공식 페이지")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${U("tools/free/")}">무료로 시작</a></nav>`,
  });
}

/* ── 대안·비교·용도별 ── */

function emitAlternatives() {
  let n = 0;
  for (const id of ALT_IDS) {
    const t = toolById.get(id);
    if (!t) continue;
    const alt = altOf(t);
    const c = catOf(t);
    const path = `tools/${id}/alternatives/`;
    const v = variant(id, 2);
    const nf = alt.filter((x) => x.freeStart === true).length;
    const pairs = pairsOf(id);
    emitPage({
      path, title: `${t.name} 대신 쓸 수 있는 ${c.noun} ${alt.length}가지`,
      description: v ? `${t.name} 외에 같은 ${c.label} 분야에서 쓸 수 있는 도구 ${alt.length}개를 표로 견줍니다. 무료 시작 여부(확인된 ${nf}개), 가장 싼 유료 요금, 한국어 화면을 확인일과 함께 봅니다.`
        : `${t.name} 대신 살펴볼 ${c.label} 도구 ${alt.length}가지. 무료 조건과 가장 싼 유료 요금, 한국어 화면 지원을 한 표에 모았습니다.`,
      ld: itemListOf(`${t.name} 대안`, alt.map((x) => ({ name: x.name, url: U(toolPath(x.id)) }))),
      lastmod: toolsStamp, priority: "0.5",
      crumbs: [["AI 도구", "tools/"], [t.name, toolPath(id)], ["대안", path]],
      body: `<h1>${esc(t.name)} 대신 쓸 수 있는 ${esc(c.noun)} ${alt.length}가지</h1>
<p class="sum">${esc(t.name)} 대신 쓸 수 있는 ${esc(c.label)} 분야의 도구를 한 표로 모았습니다. 순서는 데이터 순서일 뿐 우열이 아닙니다.${t.own ? "" : ""} 확인되지 않은 값은 「${NEED}」입니다.</p>
<p>기준이 되는 ${toolA(t)}: 무료 시작 ${esc(freeLabel(t))} · 가장 싼 유료 요금 ${esc(priceLabel(t))} · 한국어 화면 ${esc(koLabel(t))}</p>
${toolTable(alt)}
${alt.some((x) => x.own) ? `<p class="note">쿠키드림은 AI 레이더 운영사가 만든 서비스입니다(운영사 서비스).</p>` : ""}
<h2>대안을 고르는 기준</h2>
<ul>${c.tips.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
${pairs.length ? `<h2>1:1 비교</h2><ul>${pairs.map((p) => `<li><a href="${U(p.path)}">${esc(p.a.name)} vs ${esc(p.b.name)}</a></li>`).join("")}</ul>` : ""}
${stampLine(toolsStamp, "각 도구 상세 페이지의 공식 요금 페이지")}
<nav class="back"><a href="${U(toolPath(id))}">${esc(t.name)} 상세</a><a href="${U(`tools/category/${c.slug}/`)}">${esc(c.label)} 분야 전체</a></nav>`,
    });
    n++;
  }
  return n;
}

function cmpLines(a, b) {
  const L = [];
  const freeOf = (x) => x.freeStart === true;
  const note = (x) => (norm(x.freeNote) ? `(${norm(x.freeNote)})` : "");
  if (freeOf(a) && freeOf(b)) L.push([null, `두 도구 모두 무료로 시작할 수 있습니다. 무료 조건이 ${a.name} ${norm(a.freeNote) || NEED}, ${b.name} ${norm(b.freeNote) || NEED}로 달라 한도를 견주어 보세요.`]);
  else if (freeOf(a) || freeOf(b)) {
    const f = freeOf(a) ? a : b, o = f === a ? b : a;
    L.push([f.name, `무료로 먼저 써 보고 싶다면 — 무료 시작이 확인된 쪽은 ${f.name}${note(f)}입니다.`]);
    L.push([o.name, `${o.name}: ${o.freeStart === false ? "무료로 시작하는 방식은 제공하지 않는 것으로 확인됩니다" : "무료 시작 여부는 확인 전입니다"}. 처음부터 유료 요금제를 보고 정하는 경우에 해당합니다.`]);
  }
  if (a.koreanUI === true && b.koreanUI === true) L.push([null, "두 도구 모두 한국어 화면을 지원하는 것으로 확인됩니다."]);
  else if (a.koreanUI === true || b.koreanUI === true) {
    const k = a.koreanUI === true ? a : b, o = k === a ? b : a;
    L.push([k.name, `한국어 화면이 편한 경우 — 한국어 화면 지원이 확인된 쪽은 ${k.name}입니다. ${o.name}의 한국어 화면 지원 여부는 ${o.koreanUI === false ? "미지원으로 확인됩니다" : "아직 확인 전입니다"}.`]);
  }
  if (a.priceMonthly != null && b.priceMonthly != null) {
    if (a.priceCurrency === b.priceCurrency && a.priceMonthly !== b.priceMonthly) {
      const lo = a.priceMonthly < b.priceMonthly ? a : b, hi = lo === a ? b : a;
      L.push([lo.name, `공개된 가장 싼 유료 요금만 놓고 보면 ${lo.name}(${norm(lo.price)})이 ${hi.name}(${norm(hi.price)})보다 낮습니다. 요금제마다 한도와 기능이 달라 이 숫자만으로 고르기는 어렵습니다.`]);
    } else if (a.priceCurrency !== b.priceCurrency) L.push([null, `가장 싼 유료 요금은 ${a.name} ${norm(a.price)}, ${b.name} ${norm(b.price)}로 통화가 달라 직접 환산해 봐야 합니다.`]);
    else L.push([null, `가장 싼 유료 요금은 두 도구가 ${norm(a.price)}로 같습니다. 포함된 한도와 기능이 같은지는 따로 확인하세요.`]);
  } else if (a.priceMonthly != null || b.priceMonthly != null) {
    const p = a.priceMonthly != null ? a : b, o = p === a ? b : a;
    L.push([null, `가장 싼 유료 요금이 확인된 쪽은 ${p.name}(${norm(p.price)})이고, ${o.name}의 요금은 ${NEED}입니다.`]);
  }
  if (L.length < 2) L.push([null, `요금제 이름과 한도는 수시로 바뀝니다. 결정 전에 두 도구의 공식 요금 페이지를 직접 확인하세요.`]);
  return L;
}

function emitCompare() {
  for (const p of cmpPairs) {
    const { a, b, path } = p;
    const sameCat = a.category === b.category;
    const lines = cmpLines(a, b);
    const v = variant(a.id + b.id, 3);
    const title = v === 0 ? `${a.name} vs ${b.name} — 요금·무료 조건 비교` : v === 1 ? `${a.name} · ${b.name} 비교: 무료 시작과 가격 차이` : `${a.name} · ${b.name}, 무엇이 다를까 — 요금 비교`;
    const facts = [`무료 시작 ${a.name} ${freeLabel(a)} / ${b.name} ${freeLabel(b)}`, `가장 싼 유료 요금 ${priceLabel(a)} / ${priceLabel(b)}`].join(", ");
    const description = v === 0 ? `${a.name} · ${b.name} 두 도구를 확인된 데이터로 견줍니다. ${facts}. 우열을 가리지 않고 사실만 정리했습니다.`
      : v === 1 ? `${facts}. ${sameCat ? catOf(a).label + " 분야의" : "서로 다른 분야의"} 두 도구를 한국어 화면 지원 여부와 함께 비교합니다.`
      : `무료로 시작할 수 있는지, 얼마부터 유료인지, 한국어 화면이 있는지. ${a.name} · ${b.name}의 확인된 정보를 표로 정리했습니다.`;
    const row = (k, fa, fb) => `<tr><th scope="row">${esc(k)}</th><td>${fa}</td><td>${fb}</td></tr>`;
    const lnk = (t, u) => (u ? `<a href="${esc(u)}" target="_blank" rel="nofollow noopener">보기</a>` : NEED);
    emitPage({
      path, title, description,
      ld: itemListOf(`${a.name} vs ${b.name}`, [{ name: a.name, url: U(toolPath(a.id)) }, { name: b.name, url: U(toolPath(b.id)) }]),
      lastmod: [checkedOf(a), checkedOf(b)].sort().pop(), priority: "0.5",
      crumbs: [["1:1 비교", "compare/"], [`${a.name} vs ${b.name}`, path]],
      body: `<h1>${esc(a.name)} vs ${esc(b.name)}</h1>
<p class="sum">${esc(a.name)} · ${esc(b.name)} 두 도구의 무료 시작 여부, 가장 싼 유료 요금, 한국어 화면 지원을 확인된 데이터로 견주었습니다. 어느 쪽이 더 낫다고 판단하지 않으며, 확인되지 않은 값은 「${NEED}」입니다.</p>
<div class="tw"><table><thead><tr><th scope="col">항목</th><th scope="col">${toolA(a)}</th><th scope="col">${toolA(b)}</th></tr></thead><tbody>
${row("분야", esc(catOf(a).label), esc(catOf(b).label))}
${row("설명", esc(norm(a.desc)), esc(norm(b.desc)))}
${row("무료 시작", esc(freeLabel(a)), esc(freeLabel(b)))}
${row("무료 조건", esc(freeCond(a)), esc(freeCond(b)))}
${row("가장 싼 유료 요금", esc(priceLabel(a)), esc(priceLabel(b)))}
${row("한국어 화면", esc(koLabel(a)), esc(koLabel(b)))}
${row("확인일", esc(checkedOf(a)), esc(checkedOf(b)))}
${row("출처", lnk(a, srcUrl(a)), lnk(b, srcUrl(b)))}
${row("공식 사이트", httpUrl(a.url) ? `<a href="${esc(httpUrl(a.url))}" target="_blank" rel="nofollow noopener">열기</a>` : NEED, httpUrl(b.url) ? `<a href="${esc(httpUrl(b.url))}" target="_blank" rel="nofollow noopener">열기</a>` : NEED)}
</tbody></table></div>
<h2>이런 경우에는</h2>
<ul class="ways">${lines.map(([who, text]) => `<li><strong>${who ? `이런 경우 ${esc(who)}` : "함께 볼 점"}</strong> — ${esc(text)}</li>`).join("")}</ul>
<p class="note">위 내용은 데이터에서 확인된 사실만으로 조립한 정리이며 성능·품질의 우열을 뜻하지 않습니다.</p>
<p><a class="go sec" href="${SITE_BASE}/#tools?compare=${esc(a.id)},${esc(b.id)}">AI 레이더에서 비교하기</a></p>
${stampLine([checkedOf(a), checkedOf(b)].sort().pop(), `${esc(a.name)} · ${esc(b.name)} 공식 요금 페이지(위 표의 출처)`)}
<nav class="back"><a href="${U(toolPath(a.id))}">${esc(a.name)} 상세</a><a href="${U(toolPath(b.id))}">${esc(b.name)} 상세</a><a href="${U("compare/")}">다른 비교 보기</a></nav>`,
    });
  }
  emitPage({
    path: "compare/", title: `AI 도구 1:1 비교 ${cmpPairs.length}쌍 — 요금·무료 조건`,
    description: `많이 견주는 AI 도구 ${cmpPairs.length}쌍의 무료 시작 여부, 가장 싼 유료 요금, 한국어 화면 지원을 확인된 정보로만 비교합니다.`,
    ld: itemListOf("AI 도구 1:1 비교", cmpPairs.map((p) => ({ name: `${p.a.name} vs ${p.b.name}`, url: U(p.path) }))),
    lastmod: toolsStamp, priority: "0.7", crumbs: [["1:1 비교", "compare/"]],
    body: `<h1>AI 도구 1:1 비교</h1>
<p class="sum">자주 견주는 AI 도구 두 개씩을 확인된 정보로 비교합니다. 요금이나 무료 조건의 출처가 확인된 쌍만 실었고, 우열은 가리지 않습니다.</p>
<ul>${cmpPairs.map((p) => `<li><a href="${U(p.path)}">${esc(p.a.name)} vs ${esc(p.b.name)}</a><br><span class="src">${esc(catOf(p.a).label)}${p.a.category !== p.b.category ? ` · ${esc(catOf(p.b).label)}` : ""}</span></li>`).join("")}</ul>
${stampLine(toolsStamp, "각 도구의 공식 요금 페이지")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${SITE_BASE}/#tools">AI 레이더에서 보기</a></nav>`,
  });
}

function emitForPages() {
  for (const pf of PROFILES) {
    const list = pickForProfile(pf);
    const recs = pf.recipes.map((id) => RECIPES.find((r) => r.id === id)).filter(Boolean);
    const path = `tools/for/${pf.slug}/`;
    emitPage({
      path, title: `${pf.label}에게 맞는 무료 AI 도구 ${list.length}가지`,
      description: `${pf.intro} 무료로 시작할 수 있다고 확인된 도구 ${list.length}개와 함께 쓰는 조합 레시피를 정리했습니다.`,
      ld: itemListOf(`${pf.label}을 위한 AI 도구`, list.map((t) => ({ name: t.name, url: U(toolPath(t.id)) }))),
      lastmod: toolsStamp, priority: "0.7", crumbs: [["AI 도구", "tools/"], [`${pf.label}용`, path]],
      body: `<h1>${esc(pf.label)}에게 맞는 AI 도구 ${list.length}가지</h1>
<p class="sum">${esc(pf.intro)} ${esc(pf.cats.join("·"))} 분야에서 무료 시작이 확인된 도구를 골랐고, 한국어 화면이 확인된 도구를 앞에 두었습니다. 순서는 우열이 아닙니다.</p>
${toolTable(list, { cat: true })}
<h2>조합 레시피</h2>
${recs.length ? `<ul>${recs.map((r) => `<li><a href="${U(`recipes/${r.id}/`)}">${esc(r.title)}</a><br><span class="src">${esc(r.who)} · ${esc(r.time)}</span></li>`).join("")}</ul>` : ""}
<h2>다른 용도</h2>
<ul>${PROFILES.filter((x) => x !== pf).map((x) => `<li><a href="${U(`tools/for/${x.slug}/`)}">${esc(x.label)}에게 맞는 AI 도구</a></li>`).join("")}</ul>
${stampLine(toolsStamp, "각 도구 상세 페이지의 공식 요금 페이지")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${U("tools/free/")}">무료로 시작</a></nav>`,
    });
  }
}

/* ── 순위·레시피·구독료·변경기록 ── */

const ORG = { openai: "OpenAI", google: "Google", meta: "Meta", anthropic: "Anthropic", "microsoft-ai": "Microsoft AI", xai: "xAI", bytedance: "ByteDance", kling: "Kling", "deepseek-ai": "DeepSeek" };
const orgName = (o) => ORG[o] || o;
const hasScore = (it) => it.score !== undefined && it.score !== null && it.score !== "";
const boardNames = () => BOARDS.map((b) => b.label).join("·");
const boardSources = () => [...new Set(BOARDS.map((b) => b.source))].join(", ");

function emitRanking() {
  if (!BOARDS.length) return;
  const stamp = dateOf(rankData.updatedAt);
  const latest = BOARDS.map((b) => norm(b.asOf)).filter(Boolean).sort().pop() || stamp;
  emitPage({
    path: "ranking/", title: `AI 순위 — ${boardNames()} (${latest} 기준)`,
    description: `${boardNames()} 순위를 출처(${boardSources()})·기준·기준일과 함께 정리했습니다.`,
    ld: itemListOf("AI 순위 보드", BOARDS.map((b) => ({ name: `${b.label} 순위`, url: U(`ranking/#${b.key}`) }))),
    lastmod: stamp, priority: "0.8", crumbs: [["AI 순위", "ranking/"]],
    body: `<h1>AI 순위</h1>
<p class="sum">${esc(boardNames())} 순위입니다. 판마다 기준과 출처가 다르니 표 위의 설명을 함께 보세요. 순위가 높다고 모든 용도에서 더 좋다는 뜻은 아니며, 기준일 시점의 값입니다.</p>
${BOARDS.map(
  (b) => `<h2 id="${esc(b.key)}">${esc(b.label)} 순위 (기준일 ${esc(b.asOf)})</h2>
<p class="src">기준: ${esc(b.basis)} · 출처: ${httpUrl(b.sourceUrl) ? `<a href="${esc(httpUrl(b.sourceUrl))}" target="_blank" rel="nofollow noopener">${esc(b.source)}</a>` : esc(b.source)}</p>
<div class="tw"><table><thead><tr><th scope="col">순위</th><th scope="col">이름</th><th scope="col">개발사·제작자</th>${(b.items || []).some(hasScore) ? `<th scope="col">${esc(b.unit === "스타" ? "GitHub 스타" : b.unit === "회" ? "재생수" : "점수")}</th>` : ""}</tr></thead><tbody>
${(b.items || []).map((it) => `<tr><td class="n">${esc(it.rank)}</td><td>${httpUrl(it.url) ? `<a href="${esc(httpUrl(it.url))}" target="_blank" rel="nofollow noopener">${esc(it.name)}</a>` : esc(it.name)}</td><td>${esc(orgName(it.org))}</td>${(b.items || []).some(hasScore) ? `<td class="n">${hasScore(it) ? esc(Number(it.score).toLocaleString("en-US", b.unit === "점" ? { minimumFractionDigits: 1, maximumFractionDigits: 1 } : {})) + esc(b.unit === "스타" ? "" : b.unit) : ""}</td>` : ""}</tr>`).join("\n")}
</tbody></table></div>`
).join("\n")}
<p class="note">LMArena 데이터는 CC BY 4.0 라이선스로 공개된 자료를 가공해 옮긴 것이며, 원본은 위 출처 링크에서 볼 수 있습니다. 순위는 수집 시점에 따라 바뀝니다.</p>
${stampLine(stamp, esc(boardSources()))}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${SITE_BASE}/#tools">AI 레이더에서 보기</a></nav>`,
  });
}

function stepTool(s) {
  const t = toolById.get(s.tool);
  return t ? `<span class="tn">${logo(t)}${toolA(t)}</span>` : esc(s.tool);
}
function emitRecipes() {
  if (!RECIPES.length) return;
  const stamp = dateOf(recipeData.updatedAt);
  for (const r of RECIPES) {
    const path = `recipes/${r.id}/`;
    const tools = [...new Set((r.steps || []).map((s) => s.tool))].map((id) => toolById.get(id)).filter(Boolean);
    const others = RECIPES.filter((x) => x.id !== r.id);
    emitPage({
      path, title: `${r.title} — AI 도구 ${tools.length}개 조합 (${r.time})`,
      description: `${r.who}를 위한 조합 레시피. ${(r.steps || []).length}단계, 약 ${r.time} 걸립니다. 쓰는 도구: ${tools.map((t) => t.name).join(", ")}.`,
      ld: { "@context": "https://schema.org", "@type": "HowTo", name: r.title, step: (r.steps || []).map((s, i) => ({ "@type": "HowToStep", position: i + 1, name: toolById.get(s.tool) ? toolById.get(s.tool).name : s.tool, text: s.do })) },
      lastmod: stamp, priority: "0.6", ogType: "article", crumbs: [["조합 레시피", "recipes/"], [r.title, path]],
      body: `<h1>${esc(r.title)}</h1>
<p class="sum">${esc(r.who)}를 위한 조합입니다. 예상 소요 시간은 ${esc(r.time)}이며, 도구 ${tools.length}개를 ${(r.steps || []).length}단계로 이어 씁니다. 시간은 대략의 가늠이고 작업량에 따라 달라집니다.</p>
<h2>단계</h2>
<ol>${(r.steps || []).map((s) => `<li>${stepTool(s)}<br>${esc(s.do)}</li>`).join("")}</ol>
<h2>쓰는 도구</h2>
${toolTable(tools)}
<h2>다른 레시피</h2>
<ul>${others.map((x) => `<li><a href="${U(`recipes/${x.id}/`)}">${esc(x.title)}</a> <span class="src">${esc(x.who)} · ${esc(x.time)}</span></li>`).join("")}</ul>
<p><a class="go sec" href="${SITE_BASE}/#tools?recipe=${esc(r.id)}">AI 레이더에서 보기</a></p>
${stampLine(stamp, "AI 레이더 자체 정리 · 도구별 요금은 각 도구 상세 페이지의 출처")}
<nav class="back"><a href="${U("recipes/")}">레시피 전체</a><a href="${U("tools/")}">AI 도구 전체</a></nav>`,
    });
  }
  emitPage({
    path: "recipes/", title: `AI 도구 조합 레시피 ${RECIPES.length}가지 — 쇼츠·발표·홍보`,
    description: `쇼츠 제작, 공모전 출품, 가게 홍보, 발표 자료처럼 목적별로 AI 도구를 이어 쓰는 방법 ${RECIPES.length}가지를 단계와 소요 시간으로 정리했습니다.`,
    ld: itemListOf("AI 도구 조합 레시피", RECIPES.map((r) => ({ name: r.title, url: U(`recipes/${r.id}/`) }))),
    lastmod: stamp, priority: "0.7", crumbs: [["조합 레시피", "recipes/"]],
    body: `<h1>AI 도구 조합 레시피</h1>
<p class="sum">하나의 도구로 끝나지 않는 일을 여러 AI 도구로 나눠 하는 방법을 모았습니다. 단계마다 어떤 도구에 무엇을 시키는지 적었습니다.</p>
<ul class="cards">${RECIPES.map((r) => `<li><a class="card" href="${U(`recipes/${r.id}/`)}"><span><b>${esc(r.title)}</b><span class="ds">${esc(r.who)} · ${esc(r.time)}</span><span class="mt">${esc([...new Set((r.steps || []).map((s) => (toolById.get(s.tool) || { name: s.tool }).name))].join(" → "))}</span></span></a></li>`).join("")}</ul>
${stampLine(stamp, "AI 레이더 자체 정리")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${SITE_BASE}/#tools">AI 레이더에서 보기</a></nav>`,
  });
}

function emitSubscriptions() {
  const priced = TOOLS.filter((t) => t.priceMonthly != null);
  emitPage({
    path: "subscriptions/", title: `AI 구독료 계산기 — 내 AI 구독 월·연 합계 (${priced.length}개 요금 확인)`,
    description: `쓰고 있는 AI 서비스 구독을 담으면 월 합계와 연 합계를 원화로 계산합니다. 가장 싼 유료 요금이 확인된 도구 ${priced.length}개의 월 요금을 표로 정리했습니다.`,
    ld: itemListOf("가장 싼 유료 요금이 확인된 AI 도구", priced.map((t) => ({ name: t.name, url: U(toolPath(t.id)) }))),
    lastmod: toolsStamp, priority: "0.7", crumbs: [["구독료 계산기", "subscriptions/"]],
    body: `<h1>AI 구독료 계산기</h1>
<p class="sum">여러 AI 서비스를 구독하다 보면 한 달에 얼마를 쓰는지 놓치기 쉽습니다. AI 레이더의 구독료 계산기는 쓰는 도구를 담으면 월 합계와 연 합계를 원화로 보여 줍니다.</p>
<h2>할 수 있는 일</h2>
<ul>
<li>구독 중인 도구를 목록에서 골라 담거나, 목록에 없는 서비스를 이름과 금액으로 직접 추가합니다.</li>
<li>금액은 가장 싼 유료 요금이 기본값이고, 실제로 내는 금액으로 고칠 수 있습니다. 월 결제와 연 결제를 구분합니다.</li>
<li>달러 요금은 직접 넣은 환율로 원화로 바꿔 합산합니다.</li>
<li>갱신일을 넣은 구독은 캘린더 파일(.ics)로 내려받아 구글·애플·아웃룩 캘린더에서 가져올 수 있습니다.</li>
</ul>
<p><a class="go" href="${SITE_BASE}/#subs">구독료 계산하러 가기 →</a><a class="go sec" href="${U("tools/")}">AI 도구 보기</a></p>
<h2>월 요금이 확인된 도구</h2>
<p>아래 표는 가장 싼 유료 요금이 확인된 ${priced.length}개 도구입니다. 확인되지 않은 도구는 표에서 제외했고, 요금은 바뀔 수 있습니다.</p>
<div class="tw"><table><thead><tr><th scope="col">도구</th><th scope="col">분야</th><th scope="col">가장 싼 유료 요금</th><th scope="col">무료 시작</th><th scope="col">확인일</th></tr></thead><tbody>
${priced.map((t) => `<tr><td><span class="tn">${logo(t)}${toolA(t)}</span></td><td>${esc(catOf(t).label)}</td><td>${esc(priceLabel(t))}</td><td class="n">${esc(freeLabel(t))}</td><td class="n">${esc(checkedOf(t))}</td></tr>`).join("\n")}
</tbody></table></div>
${stampLine(toolsStamp, "각 도구 상세 페이지의 공식 요금 페이지")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a><a href="${SITE_BASE}/#subs">구독료 계산기 열기</a></nav>`,
  });
}

function emitChanges() {
  const byDate = new Map();
  for (const c of CHANGES) {
    if (!byDate.has(c.date)) byDate.set(c.date, []);
    byDate.get(c.date).push(c);
  }
  const stamp = CHANGES[0] ? CHANGES[0].date : toolsStamp;
  emitPage({
    path: "tools/changes/", title: "AI 도구 요금·무료 조건 변경 기록",
    description: "AI 도구의 가장 싼 유료 요금, 무료 시작 여부와 조건, 한국어 화면 지원이 바뀐 내용을 날짜별로 자동 기록합니다.",
    ld: itemListOf("AI 도구 변경 기록", CHANGES.slice(0, 50).map((c) => ({ name: `${c.name} ${changeText(c)}`, url: U(toolPath(c.id)) }))),
    lastmod: stamp, priority: "0.5", crumbs: [["AI 도구", "tools/"], ["변경 기록", "tools/changes/"]],
    body: `<h1>AI 도구 요금·무료 조건 변경 기록</h1>
<p class="sum">매일 도구 데이터를 이전 기록과 견주어 바뀐 값을 자동으로 남깁니다. 「${NEED} → 값」은 새로 확인된 값입니다.</p>
${byDate.size ? [...byDate.entries()].map(([d, list]) => `<h2>${esc(d)}</h2><ul>${list.map((c) => `<li>${toolById.get(c.id) ? toolA(toolById.get(c.id)) : esc(c.name)} — ${esc(changeText(c))}</li>`).join("")}</ul>`).join("\n") : `<p>아직 기록된 변경이 없습니다.</p>`}
${stampLine(stamp, "AI 레이더 자동 비교(각 도구의 공식 요금 페이지 기준)")}
<nav class="back"><a href="${U("tools/")}">AI 도구 전체</a></nav>`,
  });
}

/* ── 주간 정리 ── */

function isoWeek(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d);
  const day = (new Date(t).getUTCDay() + 6) % 7;
  const monday = t - day * 86400000;
  const thu = monday + 3 * 86400000;
  const yr = new Date(thu).getUTCFullYear();
  const jan4 = Date.UTC(yr, 0, 4);
  const w1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86400000;
  const wk = Math.floor((monday - w1) / (7 * 86400000)) + 1;
  const f = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { key: `${yr}-W${String(wk).padStart(2, "0")}`, start: f(monday), end: f(monday + 6 * 86400000) };
}
const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;

const weeklyList = [];
function emitWeekly() {
  const reports = REPORTS;
  const weeks = new Map();
  const ensure = (iso) => {
    const w = isoWeek(iso);
    if (!weeks.has(w.key)) weeks.set(w.key, { ...w, reports: [] });
    return weeks.get(w.key);
  };
  ensure(today);
  const seen = new Set();
  for (const r of reports) {
    const date = isoDate(r.report_date);
    if (!date || seen.has(date)) continue;
    seen.add(date);
    ensure(date).reports.push({ date, content: r.content });
  }
  const firstSeen = (kind, w) => Object.entries(slugStore.entries).filter(([k, e]) => k.startsWith(kind + "|") && e.first_seen >= w.start && e.first_seen <= w.end).length;
  const curKey = isoWeek(today).key;
  const soonAll = [
    ...contestPool.map((it) => ({ ...it, kind: "공모전" })),
    ...fundingPool.map((it) => ({ ...it, kind: "지원사업" })),
  ].filter((it) => dday(it.iso) >= 0 && dday(it.iso) <= 14).sort((a, b) => (a.iso < b.iso ? -1 : 1)).slice(0, 10);

  for (const w of [...weeks.values()].sort((a, b) => (a.key < b.key ? 1 : -1))) {
    const isCur = w.key === curKey;
    const path = `weekly/${w.key}/`;
    const reps = w.reports.sort((a, b) => (a.date < b.date ? -1 : 1));
    const nc = firstSeen("contest", w), nf = firstSeen("funding", w);
    const chs = CHANGES.filter((c) => c.date >= w.start && c.date <= w.end);
    const boards = BOARDS.filter((b) => b.items && b.items[0] && (isCur || (b.asOf >= w.start && b.asOf <= w.end)));
    if (!reps.length && !isCur) continue;
    const lastmod = w.end < today ? w.end : today;
    const range = `${md(w.start)}~${md(w.end)}`;
    const heads = reps.map((r) => {
      const first = String(r.content || "").split(/\r?\n/).map((l) => l.trim().replace(LEAD_IMG, "")).find((l) => BULLET.test(l));
      return { date: r.date, b: first ? parseBullet(first) : null };
    });
    weeklyList.push({ key: w.key, range, url: U(path), name: `${w.key} 주간 정리 (${range})`, lastmod });
    emitPage({
      path, title: `AI 레이더 주간 정리 ${w.key} (${range}) — 브리핑·공모전·순위`,
      description: `${range} 한 주간 AI 업계 브리핑 대표 기사${nc || nf ? `, 새로 올라온 공모전 ${nc}건·지원사업 ${nf}건` : ""}${chs.length ? `, 도구 변경 ${chs.length}건` : ""}을 자동으로 정리했습니다.`,
      ld: itemListOf(`${w.key} 주간 정리`, heads.filter((h) => h.b).map((h) => ({ name: h.b.title, url: U(`briefing/${h.date}.html`) }))),
      lastmod, priority: "0.4", ogType: "article", crumbs: [["주간 정리", "weekly/"], [w.key, path]],
      body: `<h1>AI 레이더 주간 정리 ${esc(w.key)} (${esc(range)})</h1>
<p class="note">이 페이지는 수집된 데이터로 자동 생성한 정리이며, 사람이 직접 쓴 글이 아닙니다. 기사 제목은 원문 링크로 이어집니다.</p>
<h2>날짜별 대표 기사</h2>
${heads.length ? `<ul>${heads.map((h) => `<li><span class="src">${esc(h.date)}</span> ${h.b ? (h.b.src ? `<a href="${esc(h.b.src)}" target="_blank" rel="nofollow noopener">${esc(h.b.title)}</a>` : esc(h.b.title)) : "대표 기사 없음"} · <a href="${U(`briefing/${h.date}.html`)}">그날 브리핑 전체</a></li>`).join("")}</ul>` : `<p>이 주에 올라온 브리핑이 아직 없습니다.</p>`}
<h2>새로 올라온 공모전·지원사업</h2>
<p>이 주에 처음 수집된 공모전 ${nc}건, 지원사업 ${nf}건입니다(첫 수집일 기준). 전체는 <a href="${U("contests/")}">공모전</a>·<a href="${U("funding/")}">지원사업</a> 페이지에서 봅니다.</p>
${isCur && soonAll.length ? `<h2>마감 임박 ${soonAll.length}건 (14일 이내)</h2><ul>${soonAll.map((it) => `<li><a href="${esc(it.url)}">${esc(it.name)}</a> <span class="src">${esc(it.kind)} · ${esc(ddayLabel(it.iso))} · 마감 ${esc(it.iso)}</span></li>`).join("")}</ul>` : ""}
<h2>AI 도구 변경 기록</h2>
${chs.length ? `<ul>${chs.map((c) => `<li><span class="src">${esc(c.date)}</span> ${toolById.get(c.id) ? toolA(toolById.get(c.id)) : esc(c.name)} — ${esc(changeText(c))}</li>`).join("")}</ul>` : `<p>이 주에 기록된 변경이 없습니다.</p>`}
${boards.length ? `<h2>순위 1위</h2><ul>${boards.map((b) => `<li>${esc(b.label)}: ${esc(b.items[0].name)} (${esc(orgName(b.items[0].org))}) <span class="src">기준일 ${esc(b.asOf)}</span></li>`).join("")}</ul><p><a href="${U("ranking/")}">순위 전체 보기</a></p>` : ""}
${stampLine(lastmod, `AI 레이더 수집 데이터(브리핑 원문 링크, 공모전·지원사업 공고, ${esc(boardSources())})`)}
<nav class="back"><a href="${U("weekly/")}">주간 정리 전체</a><a href="${U("briefing/")}">브리핑 아카이브</a></nav>`,
    });
  }
  emitPage({
    path: "weekly/", title: "AI 레이더 주간 정리 모음 — 브리핑·공모전·순위",
    description: "한 주 동안의 AI 브리핑 대표 기사, 새 공모전·지원사업, 도구 변경, 순위 1위를 자동으로 모은 주간 정리 목록입니다.",
    ld: itemListOf("AI 레이더 주간 정리", weeklyList.map((x) => ({ name: x.name, url: x.url }))),
    lastmod: today, priority: "0.6", crumbs: [["주간 정리", "weekly/"]],
    body: `<h1>주간 정리</h1>
<p class="sum">수집된 데이터로 한 주를 자동으로 정리한 페이지 모음입니다. 사람이 쓴 글이 아니라 자동 정리입니다.</p>
<ul>${weeklyList.map((x) => `<li><a href="${esc(x.url)}">${esc(x.name)}</a></li>`).join("")}</ul>
${stampLine(today, "AI 레이더 수집 데이터")}
<nav class="back"><a href="${U("briefing/")}">브리핑 아카이브</a><a href="${U("tools/changes/")}">도구 변경 기록</a></nav>`,
  });
}

/* ── 소개(/about/) ── */

function emitAbout() {
  emitPage({
    path: "about/", title: "AI 레이더 소개 — AI 공모전·지원사업·도구 정보 포털",
    description: "AI 레이더는 AI 공모전, 영화제, 정부 지원사업, 업계 브리핑, AI 도구 요금 정보를 한곳에 모은 공개 정보 서비스입니다. 데이터 출처와 갱신 주기, 운영 주체를 안내합니다.",
    ld: { "@context": "https://schema.org", "@type": "AboutPage", name: "AI 레이더 소개", url: U("about/") },
    lastmod: today, priority: "0.6", crumbs: [["AI 레이더 소개", "about/"]],
    body: `<h1>AI 레이더 소개</h1>
<p class="sum">AI 레이더(ai-radar.kr)는 AI 영상·생성형 AI 분야의 공모전, 영화제, 정부 지원사업, 업계 브리핑, AI 도구 정보를 한 화면에서 볼 수 있게 모은 공개 정보 서비스이자 커뮤니티입니다. 본 화면은 자바스크립트로 동작하는 한 장짜리 앱이고, 이 페이지들은 같은 데이터를 자바스크립트 없이 읽을 수 있게 만든 정적 사본입니다.</p>
<h2>메뉴별 안내</h2>
<ul>
<li><a href="${U("contests/")}">공모전</a> — 국내외 AI 영상·생성형 AI 공모전의 마감일과 주최, 접수 상태.</li>
<li><a href="${U("festivals/")}">영화제</a> — AI 영화·영상을 받는 영화제와 페스티벌의 출품 마감.</li>
<li><a href="${U("funding/")}">지원사업</a> — K-Startup 등 공개 공고 중 AI·디지털·데이터 관련 지원사업.</li>
<li><a href="${U("tools/")}">AI 도구</a> — ${TOOLS.length}개 도구의 무료 시작 여부, 가장 싼 유료 요금, 한국어 화면 지원(확인일·출처 표기). <a href="${U("compare/")}">1:1 비교</a>, <a href="${U("tools/changes/")}">변경 기록</a>.</li>
<li><a href="${U("ranking/")}">AI 순위</a> — ${esc(boardNames())} 순위.</li>
<li><a href="${U("recipes/")}">조합 레시피</a> — 목적별로 여러 AI 도구를 이어 쓰는 방법.</li>
<li><a href="${U("subscriptions/")}">구독료 계산기</a> — 쓰는 AI 구독의 월·연 합계.</li>
<li><a href="${U("briefing/")}">브리핑</a>·<a href="${U("weekly/")}">주간 정리</a> — 하루 단위 업계 소식과 주 단위 자동 정리.</li>
<li><a href="${SITE_BASE}/#board">커뮤니티</a> — 이용자끼리 이야기를 나누는 곳(구글 로그인).</li>
</ul>
<h2>데이터 출처와 갱신 주기</h2>
<ul>
<li>공모전·영화제·브리핑: 공개된 공고와 기사를 매일 아침 자동 수집·정리합니다.</li>
<li>지원사업: 공공 데이터(K-Startup 공고)를 매일 갱신합니다.</li>
<li>AI 도구 요금·무료 조건: 각 도구의 공식 요금 페이지를 확인한 값이며, 확인일을 함께 표기하고 확인되지 않은 값은 「${NEED}」로 둡니다. 바뀐 내용은 <a href="${U("tools/changes/")}">변경 기록</a>에 남깁니다.</li>
<li>순위: ${esc(boardSources())}에서 가져와 판별 기준과 기준일을 표기합니다.</li>
</ul>
<p>기계가 읽는 데이터 목록은 <a href="${U("api/index.json")}">api/index.json</a>, AI·검색 서비스용 안내는 <a href="${U("llms.txt")}">llms.txt</a>, 업데이트 구독은 <a href="${U("feed.xml")}">RSS</a>입니다.</p>
<h2>인용 안내</h2>
<p>이 사이트의 정리를 인용하실 때는 「AI 레이더(ai-radar.kr)」와 해당 페이지 주소를 출처로 밝혀 주세요. 요금·마감은 바뀔 수 있으니 반드시 원문(공식 페이지)에서 다시 확인해야 합니다.</p>
<h2>운영 주체와 문의</h2>
<p>AI 레이더는 애플시드가 운영합니다. 문의 방법은 <a href="${U("privacy/")}">개인정보처리방침</a>과 <a href="${U("terms/")}">이용약관</a>의 문의 항목에 적혀 있습니다.</p>
${stampLine(today, "AI 레이더")}
<nav class="back"><a href="${SITE_BASE}/">AI 레이더 홈</a></nav>`,
  });
}

/* ── 실행 ── */

let altCount = 0;
if (TOOLS.length) {
  TOOLS.forEach((t, i) => emitToolPage(t, i));
  emitToolHubs();
  altCount = emitAlternatives();
  emitCompare();
  emitForPages();
  emitSubscriptions();
  emitChanges();
}
emitRanking();
emitRecipes();
emitWeekly();
emitAbout();

/* ── RSS ── */

const rfc = (iso) => new Date(`${iso}T07:00:00+09:00`).toUTCString();
function rss({ title, desc, selfPath, items }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${xe(title)}</title>
<link>${xe(SITE_BASE + "/")}</link>
<description>${xe(desc)}</description>
<language>ko</language>
<lastBuildDate>${xe(new Date().toUTCString())}</lastBuildDate>
<atom:link href="${xe(U(selfPath))}" rel="self" type="application/rss+xml"/>
${items.map((it) => `<item><title>${xe(it.title)}</title><link>${xe(it.url)}</link><guid isPermaLink="true">${xe(it.url)}</guid><pubDate>${xe(rfc(it.date))}</pubDate><description>${xe(it.desc)}</description></item>`).join("\n")}
</channel>
</rss>
`;
}
{
  const reps = REPORTS.map((r) => ({ date: isoDate(r.report_date), r })).filter((x) => x.date);
  const seenF = new Set();
  const items = reps
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .filter((x) => (seenF.has(x.date) ? false : seenF.add(x.date)))
    .slice(0, 20)
    .map((x) => ({ date: x.date, title: `${x.date} AI 브리핑`, url: U(`briefing/${x.date}.html`), desc: briefingHeadlines(x.r.content, 5).join(" / ") || "AI 업계 브리핑" }));
  writeFileSync(join(ROOT, "feed.xml"), rss({ title: "AI 레이더 — AI 브리핑", desc: "생성형 AI·바이브코딩·AI VFX 업계 일일 브리핑", selfPath: "feed.xml", items }));
  const soon = [...contestPool.map((it) => ({ ...it, kind: "공모전" })), ...fundingPool.map((it) => ({ ...it, kind: "지원사업" }))]
    .filter((it) => dday(it.iso) <= 14)
    .sort((a, b) => (a.iso < b.iso ? -1 : 1))
    .map((it) => ({ date: today, title: `[${it.kind}] ${it.name} — ${ddayLabel(it.iso)}`, url: it.url, desc: `마감 ${it.iso}${it.host ? ` · ${it.host}` : ""}` }));
  writeFileSync(join(ROOT, "feed-deadlines.xml"), rss({ title: "AI 레이더 — 마감 임박", desc: "마감 14일 이내 AI 공모전·지원사업", selfPath: "feed-deadlines.xml", items: soon }));
  var feedCounts = [items.length, soon.length];
}

/* ── api/index.json ── */

{
  const ep = (file, desc, fields, refresh, license) => ({ url: U(`data/${file}`), description: desc, fields, refresh, license });
  const api = {
    name: "AI 레이더 공개 데이터",
    site: SITE_BASE + "/",
    updated: today,
    note: "아래 JSON 은 사이트가 사용하는 데이터 파일을 그대로 공개한 것입니다. 인용 시 「AI 레이더(ai-radar.kr)」를 출처로 밝혀 주세요. 값이 비어 있거나 null 이면 확인되지 않은 것입니다.",
    endpoints: [
      ep("tools.json", "AI 도구 목록(요금·무료 조건·한국어 화면)", { id: "도구 식별자(상세 주소 /tools/{id}/)", name: "이름", url: "공식 주소", category: "분야", desc: "한 줄 설명", koreanUI: "한국어 화면 true/false/null(null=확인 필요)", freeStart: "무료 시작 true/false/null", freeNote: "무료 조건", price: "가장 싼 유료 요금 표기", priceMonthly: "월 요금 숫자", priceCurrency: "KRW|USD", checkedAt: "확인일", source: "확인 출처 주소", own: "운영사 서비스 여부" }, "매일(값이 바뀔 때)", "AI 레이더, 출처 표기"),
      ep("rankings.json", `순위 보드(${boardNames()})`, { "boards[].key": "보드", "boards[].asOf": "기준일", "boards[].source": "출처", "boards[].items[]": "rank·name·org·score(없는 보드도 있음)·url(있는 항목만)" }, "매일", "LMArena 부분은 CC BY 4.0, 출처 표기"),
      ep("recipes.json", "AI 도구 조합 레시피", { id: "식별자", who: "대상", time: "소요 시간", title: "제목", "steps[]": "tool(도구 id)·do(할 일)" }, "수시", "AI 레이더, 출처 표기"),
      ep("contests.json", "국내 AI 공모전", { "sections.ongoing[]": "title·organizer·submission_start/end·category·url", "sections.awaiting_results[]": "접수 마감 후 결과 대기" }, "매일", "공고 원문 출처 표기"),
      ep("overseas-contests.json", "해외 AI 공모전", { "sections.*[]": "contests.json 과 같은 형식, country 포함" }, "매일", "공고 원문 출처 표기"),
      ep("gov-pub.json", "정부 지원사업 공고", { "items[]": "nm(공고명)·org·cls·trgt·bgng·end·url" }, "매일", "공공데이터 출처 표기"),
      ep("pub.json", "영화제·브리핑", { "festivals[]": "name·host·deadline·place·url", "reports[]": "report_date·content" }, "매일", "원문 출처 표기"),
    ],
    pages: { llms: U("llms.txt"), llmsFull: U("llms-full.txt"), sitemap: U("sitemap.xml"), feed: U("feed.xml"), feedDeadlines: U("feed-deadlines.xml"), about: U("about/") },
  };
  mkdirSync(join(ROOT, "api"), { recursive: true });
  writeFileSync(join(ROOT, "api", "index.json"), JSON.stringify(api, null, 2) + "\n");
  addUrl("about/", today, "0.6");
  sitemap.pop(); // emitAbout 가 이미 넣었다
}

/* ── llms.txt / llms-full.txt ── */

{
  const freeN = TOOLS.filter((t) => t.freeStart === true).length;
  const koN = TOOLS.filter((t) => t.koreanUI === true).length;
  const L = (label, p, d) => `- [${label}](${U(p)}): ${d}`;
  const llms = `# AI 레이더

> AI 레이더(ai-radar.kr)는 AI 영상·생성형 AI 분야의 공모전, 영화제, 정부 지원사업, 업계 브리핑과 AI 도구(${TOOLS.length}개)의 요금·무료 조건을 모아 보여 주는 한국어 공개 정보 서비스입니다. 운영: 애플시드.

데이터는 매일 자동 수집·갱신됩니다. 도구 요금과 무료 조건은 공식 페이지에서 확인한 값이며 확인일을 함께 적고, 확인되지 않은 값은 「${NEED}」로 표시합니다. 인용하실 때는 「AI 레이더(ai-radar.kr)」와 해당 페이지 주소를 출처로 밝혀 주세요. 요금·마감은 바뀔 수 있으니 원문에서 다시 확인해야 합니다.

## AI 도구
${L("AI 도구 허브", "tools/", `${TOOLS.length}개 도구를 분야별로 정리`)}
${CAT_LIST.map((c) => L(`${catTools(c)}`, `tools/category/${c.slug}/`, `${c.label} 분야 도구 목록과 요금 비교표`)).join("\n")}
${L("무료로 시작할 수 있는 AI 도구", "tools/free/", `무료 시작이 확인된 도구 ${freeN}개`)}
${L("한국어 화면을 지원하는 AI 도구", "tools/korean/", `한국어 화면 지원이 확인된 도구 ${koN}개`)}
${L("용도별 추천", "tools/for/students/", "학생·직장인·영상 크리에이터·소상공인용 무료 AI 도구(주소의 students 자리에 office, creators, small-business)")}
${L("AI 도구 1:1 비교", "compare/", `자주 견주는 도구 ${cmpPairs.length}쌍의 확인된 정보 비교`)}
${L("요금·무료 조건 변경 기록", "tools/changes/", "도구 요금과 무료 조건이 바뀐 내용을 날짜별로 자동 기록")}
${L("구독료 계산기 안내", "subscriptions/", "AI 구독 월·연 합계 계산 방법과 월 요금 확인 도구 표")}

## 순위·레시피
${L("AI 순위", "ranking/", `${boardNames()} 순위(출처: ${boardSources()}), 기준일 표기`)}
${L("조합 레시피", "recipes/", `목적별로 AI 도구를 이어 쓰는 방법 ${RECIPES.length}가지`)}

## 공모전·지원사업·소식
${L("AI 공모전", "contests/", "국내외 AI 영상·생성형 AI 공모전, 마감 임박 목록 포함")}
${L("AI 영화제·페스티벌", "festivals/", "출품 마감과 개최지")}
${L("정부 지원사업", "funding/", "AI·디지털·데이터 관련 지원사업 공고와 접수 마감")}
${L("AI 업계 브리핑", "briefing/", "날짜별 일일 브리핑 아카이브")}
${L("주간 정리", "weekly/", "한 주의 브리핑·새 공모전·도구 변경·순위 1위를 자동으로 정리(자동 생성 글)")}

## 사이트·데이터
${L("AI 레이더 소개", "about/", "무엇을 하는 사이트인지, 출처·갱신 주기, 운영 주체, 문의")}
${L("공개 데이터 목록", "api/index.json", "data/*.json 엔드포인트, 필드 설명, 갱신 주기, 출처 표기")}
${L("전체 텍스트판", "llms-full.txt", "도구·순위·레시피·마감 임박 항목을 한 파일에 정리")}
${L("마감 캘린더 구독", "calendar/", "공모전·영화제·지원사업 마감일 .ics 구독 피드 안내")}
${L("RSS 브리핑", "feed.xml", "최근 브리핑 20일치")}
${L("RSS 마감 임박", "feed-deadlines.xml", "마감 14일 이내 공모전·지원사업")}
${L("사이트맵", "sitemap.xml", "전체 주소 목록")}
`;
  writeFileSync(join(ROOT, "llms.txt"), llms);

  const cell = (v) => String(v).replace(/\|/g, "\\|").replace(/\s+/g, " ");
  const soon = [...contestPool.map((it) => ({ ...it, kind: "공모전" })), ...fundingPool.map((it) => ({ ...it, kind: "지원사업" }))].filter((it) => dday(it.iso) <= 14).sort((a, b) => (a.iso < b.iso ? -1 : 1));
  const full = `# AI 레이더 전체 텍스트판

> ${SITE_BASE}/ — 생성일 ${today}. 도구 확인일은 표의 확인일 열을 따릅니다. 확인되지 않은 값은 「${NEED}」입니다. 인용 시 「AI 레이더(ai-radar.kr)」와 해당 페이지 주소를 밝혀 주세요.

## AI 도구 ${TOOLS.length}개

| 이름 | 분야 | 한 줄 설명 | 무료 시작 | 무료 조건 | 가장 싼 유료 요금 | 한국어 화면 | 확인일 | 상세 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${TOOLS.map((t) => `| ${cell(t.name)}${t.own ? " (운영사 서비스)" : ""} | ${cell(catOf(t).label)} | ${cell(norm(t.desc))} | ${freeLabel(t)} | ${cell(freeCond(t))} | ${cell(priceLabel(t))} | ${koLabel(t)} | ${checkedOf(t)} | ${U(toolPath(t.id))} |`).join("\n")}

## AI 순위 (${boardNames()})

${BOARDS.map((b) => `### ${b.label} (기준일 ${b.asOf}, 출처 ${b.source})\n기준: ${b.basis}\n${(b.items || []).map((it) => `${it.rank}. ${it.name} (${orgName(it.org)})${hasScore(it) ? ` — ${it.score}${b.unit === "스타" ? " 스타" : b.unit || ""}` : ""}`).join("\n")}`).join("\n\n")}

## 조합 레시피

${RECIPES.map((r) => `### ${r.title} (${r.who}, ${r.time})\n${(r.steps || []).map((s, i) => `${i + 1}. ${(toolById.get(s.tool) || { name: s.tool }).name}: ${s.do}`).join("\n")}\n${U(`recipes/${r.id}/`)}`).join("\n\n")}

## 마감 14일 이내 공모전·지원사업 (${soon.length}건)

${soon.length ? soon.map((it) => `- [${it.kind}] ${it.name} — 마감 ${it.iso} (${ddayLabel(it.iso)}) ${it.url}`).join("\n") : "해당 항목 없음"}
`;
  writeFileSync(join(ROOT, "llms-full.txt"), full);
  addUrl("llms.txt", today, "0.3");
  addUrl("api/index.json", today, "0.3");
}

/* ── 마감 캘린더(.ics) ── */

const icsEsc = (v) => String(v ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
// 75옥텟 줄 접기 — UTF-8 글자 중간에서 자르지 않는다. 이어지는 줄은 공백 하나로 시작한다(그 공백도 옥텟에 든다).
function icsFold(line) {
  const out = [];
  let cur = "", bytes = 0, limit = 75;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, "utf8");
    if (bytes + b > limit) { out.push(cur); cur = " "; bytes = 1; limit = 75; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join("\r\n");
}
const ymd = (iso) => iso.replace(/-/g, "");
const nextDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10); };
function buildIcs(name, events) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AI Radar//Deadlines//KO", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEsc(name)}`, "X-WR-TIMEZONE:Asia/Seoul", "REFRESH-INTERVAL;VALUE=DURATION:P1D", "X-PUBLISHED-TTL:P1D"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}@ai-radar.kr`, `DTSTAMP:${ymd(today)}T000000Z`,
      `DTSTART;VALUE=DATE:${ymd(e.iso)}`, `DTEND;VALUE=DATE:${ymd(nextDay(e.iso))}`,
      `SUMMARY:${icsEsc(`[${e.kind}] ${e.name} 마감`)}`,
      `DESCRIPTION:${icsEsc([e.host ? `주최·주관: ${e.host}` : "", e.orig ? `원문: ${e.orig}` : "", `AI 레이더: ${e.url}`].filter(Boolean).join("\n"))}`,
      `URL:${e.orig || e.url}`, "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(icsFold).join("\r\n") + "\r\n";
}
const calEvents = (kind, list) =>
  list
    .map((it) => ({ kind, name: it.name, host: it.host, url: it.url, orig: it.orig || "", iso: stillOpen(it.deadline), uid: `${kind}-${(it.url.split("/").pop() || "").replace(/\.html$/, "")}` }))
    .filter((e) => e.iso)
    .sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.uid < b.uid ? -1 : 1));
const calC = calEvents("공모전", contestGroups.flatMap((g) => g.items));
const calF = calEvents("영화제", festivalList);
const calG = calEvents("지원사업", fundingList);
const calAll = [...calC, ...calF, ...calG].sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.uid < b.uid ? -1 : 1));
mkdirSync(join(ROOT, "calendar"), { recursive: true });
const CAL_FILES = [
  ["deadlines.ics", "AI 레이더 — 전체 마감", calAll, "공모전·영화제·지원사업 전체"],
  ["contests.ics", "AI 레이더 — 공모전 마감", calC, "공모전만"],
  ["funding.ics", "AI 레이더 — 지원사업 마감", calG, "지원사업만"],
  ["festivals.ics", "AI 레이더 — 영화제 출품 마감", calF, "영화제만"],
];
for (const [f, n, ev] of CAL_FILES) writeFileSync(join(ROOT, "calendar", f), buildIcs(n, ev));
emitPage({
  path: "calendar/", title: "AI 공모전·지원사업 마감 캘린더 구독 — 구글·애플·아웃룩",
  description: `AI 공모전·영화제·지원사업 마감일 ${calAll.length}건을 내 캘린더에서 자동으로 받아 봅니다. 구글 캘린더, 애플 캘린더, 아웃룩에 주소 하나만 추가하면 매일 갱신됩니다.`,
  ld: itemListOf("마감 캘린더 피드", CAL_FILES.map(([f, n]) => ({ name: n, url: U(`calendar/${f}`) }))),
  lastmod: today, priority: "0.6", crumbs: [["마감 캘린더", "calendar/"]],
  body: `<h1>마감 캘린더 구독</h1>
<p class="sum">접수 중인 AI 공모전, 영화제 출품, 정부 지원사업의 마감일을 종일 일정으로 모은 캘린더 주소입니다. 한 번 추가해 두면 새 항목과 바뀐 마감이 매일 자동으로 반영됩니다. 현재 마감이 오늘 이후인 항목은 전체 ${calAll.length}건(공모전 ${calC.length}, 영화제 ${calF.length}, 지원사업 ${calG.length})입니다.</p>
<h2>구독 주소</h2>
<div class="tw"><table><thead><tr><th scope="col">피드</th><th scope="col">건수</th><th scope="col">주소(복사해서 사용)</th></tr></thead><tbody>
${CAL_FILES.map(([f, n, ev, d]) => `<tr><td>${esc(d)}</td><td class="n">${ev.length}</td><td><code>${esc(U(`calendar/${f}`))}</code></td></tr>`).join("\n")}
</tbody></table></div>
<h2>구글 캘린더</h2>
<ol><li>컴퓨터에서 구글 캘린더를 엽니다(앱에서는 추가할 수 없습니다).</li><li>왼쪽 「다른 캘린더」 옆 + 를 누르고 「URL로 추가」를 고릅니다.</li><li>위 표의 주소를 붙여 넣고 「캘린더 추가」를 누릅니다.</li><li>구글은 구독 캘린더를 하루에 한 번 정도 가져오므로 반영에 시간이 걸릴 수 있습니다.</li></ol>
<h2>애플 캘린더(맥·아이폰)</h2>
<ol><li>맥: 캘린더 앱에서 파일 → 새로운 캘린더 구독을 고르고 주소를 붙여 넣습니다.</li><li>아이폰: 설정 → 캘린더 → 계정 → 계정 추가 → 기타 → 구독 캘린더 추가에서 주소를 붙여 넣습니다.</li></ol>
<h2>아웃룩</h2>
<ol><li>웹 아웃룩: 캘린더 → 캘린더 추가 → 웹에서 구독을 고릅니다.</li><li>주소를 붙여 넣고 이름을 정한 뒤 가져오기를 누릅니다.</li></ol>
<p class="note">일정 제목은 「[공모전] 이름 마감」 형태이고, 설명에 주최·원문 주소·AI 레이더 상세 주소가 들어 있습니다. 마감일은 공고 기준이므로 신청 전에 원문에서 다시 확인하세요.</p>
<p><a class="go sec" href="${U("contests/")}">공모전 보기</a><a class="go sec" href="${U("funding/")}">지원사업 보기</a><a class="go sec" href="${U("festivals/")}">영화제 보기</a></p>
${stampLine(today, "각 공고 원문(항목별 설명에 주소 표기)")}
<nav class="back"><a href="${SITE_BASE}/">AI 레이더 홈</a><a href="${U("feed-deadlines.xml")}">마감 임박 RSS</a></nav>`,
});
var calCounts = [calAll.length, calC.length, calF.length, calG.length];



/* ── 합치거나 뺀 AI 도구의 옛 주소 ─────────────────────────────
   이미 색인·공유된 /tools/{id}/ 가 404 가 되지 않게 새 주소로 넘기는 작은 페이지를 둔다. sitemap 에는 넣지 않는다.
   도구를 tools.json 에서 뺄 때 여기에 "옛 id": "새 경로" 한 줄을 더한다. */
const MOVED_TOOLS = {
  magnific: "tools/freepik/", // Freepik 이 Magnific 으로 이름을 바꿔 한 항목으로 합침
  "relay-app": "tools/category/automation/", // Relay.app 서비스 종료(2026-09)
};
for (const [id, to] of Object.entries(MOVED_TOOLS)) {
  const href = esc(U(to));
  emit(`${toolPath(id)}index.html`, `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>주소가 바뀌었습니다 — ${esc(SITE_NAME)}</title>
<meta http-equiv="refresh" content="0; url=${href}">
<link rel="canonical" href="${href}">
</head>
<body>
<p>주소가 바뀌었습니다. <a href="${href}">새 페이지로 이동하기</a></p>
</body>
</html>
`);
}

/* ── 데이터에서 빠진 옛 항목 페이지도 새 틀로 ──────────────────
   원칙상 빠진 항목의 HTML 은 지우지 않는다. 대신 이번 실행에서 다시 찍지 않은 파일은
   머리말·바닥글·스타일만 새 것으로 바꾼다(내용·구조화 데이터는 그대로). 이미 바뀐 파일은 건너뛴다. */
{
  const fresh = new Set(written);
  let n = 0;
  for (const dir of ["contests", "festivals", "funding", "briefing"]) {
    const dp = join(ROOT, dir);
    if (!existsSync(dp)) continue;
    for (const f of readdirSync(dp)) {
      if (!f.endsWith(".html") || fresh.has(`${dir}/${f}`)) continue;
      const fp = join(dp, f);
      let h = readFileSync(fp, "utf8");
      if (h.includes('class="sh"')) continue;
      const pth = `${dir}/${f}`;
      h = h
        .replace(/<style>[\s\S]*?<\/style>/, () => `<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>\n<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">\n<style>${styles()}</style>`)
        .replace("<body>", () => `<body>\n${siteHeader(pth)}`)
        .replace("</main>", () => `${/확인일|수집일/.test(h) ? "" : `<p class="src">자료 수집일 ${today} · 출처: 본문의 원문 링크</p>\n`}</main>\n${siteFooter()}`)
        .replace(/\/board\/"/g, "/#board\"");
      writeFileSync(fp, h);
      n++;
    }
  }
  console.log(`옛 항목 페이지 새 틀 적용 ${n}건`);
}

/* ── sitemap.xml / robots.txt / slugs.json ───────────────────── */

const xmlEsc = (v) =>
  String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const urls = [{ path: "", lastmod: today, priority: "1.0" }, ...sitemap];
const sitemapXml =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls
    .map(
      (u) =>
        `  <url>\n    <loc>${xmlEsc(`${SITE_BASE}/${u.path}`)}</loc>\n    <lastmod>${xmlEsc(u.lastmod)}</lastmod>\n    <priority>${xmlEsc(u.priority)}</priority>\n  </url>`
    )
    .join("\n") +
  `\n</urlset>\n`;

writeFileSync(join(ROOT, "sitemap.xml"), sitemapXml);
// AI 검색·답변 서비스 크롤러를 이름으로 허용한다. 위 `User-agent: *` 가 이미 전체 허용이라
// 아래 블록은 동작을 바꾸지 않고 「AI 서비스에도 열려 있다」는 의도를 밝히는 용도다.
// 이름은 각 운영사 문서에서 확인된 표기만 쓴다(xAI·Cohere·You.com·Daum·FacebookBot 은 공식 표기를 확인하지 못해 넣지 않았다).
const AI_BOTS = [
  "GPTBot", "OAI-SearchBot", "ChatGPT-User",
  "ClaudeBot", "Claude-User", "Claude-SearchBot",
  "PerplexityBot", "Perplexity-User",
  "Google-Extended", "Applebot-Extended", "Bingbot", "CCBot",
  "meta-externalagent", "meta-externalfetcher",
  "Amazonbot", "DuckAssistBot", "MistralAI-User", "Yeti",
];
writeFileSync(
  join(ROOT, "robots.txt"),
  `User-agent: *\nAllow: /\n\n# AI 검색·답변 서비스 크롤러 명시 허용 (위 * 규칙과 같은 동작, 의도 표시용)\n` +
    AI_BOTS.map((b) => `User-agent: ${b}\nAllow: /\n`).join("\n") +
    `\nSitemap: ${SITE_BASE}/sitemap.xml\n`
);

const sorted = {};
for (const k of Object.keys(slugStore.entries).sort()) sorted[k] = slugStore.entries[k];
writeFileSync(SLUGS_PATH, JSON.stringify({ version: 1, entries: sorted }, null, 2) + "\n");

/* ── 요약 ────────────────────────────────────────────────────── */

const count = (p) => written.filter((w) => w.startsWith(p) && !w.endsWith("index.html")).length;
console.log(`공모전   ${count("contests/")}건`);
console.log(`영화제   ${count("festivals/")}건`);
console.log(`지원사업 ${count("funding/")}건 (AI 판정 통과 / 전체 ${govItems.length}건)`);
console.log(`브리핑   ${count("briefing/")}건`);
console.log(`허브     ${written.filter((w) => w.endsWith("index.html")).length}건`);
const cnt = (re) => written.filter((w) => re.test(w)).length;
console.log(`도구상세 ${cnt(/^tools\/[^/]+\/index\.html$/) - 5}건(허브류 제외 추정) 분야 ${cnt(/^tools\/category\//)} 대안 ${cnt(/alternatives\//)} 비교 ${cnt(/^compare\/.+\//)} 용도별 ${cnt(/^tools\/for\//)} 레시피 ${cnt(/^recipes\/.+\//)} 주간 ${cnt(/^weekly\/.+\//)}`);
console.log(`피드 항목 ${feedCounts} / 캘린더(전체,공모전,영화제,지원사업) ${calCounts} / 건너뛴 비교쌍 ${skippedPairs.join("; ") || "없음"}`);
console.log(`sitemap  ${urls.length}개 URL`);
console.log(`slugs    ${Object.keys(sorted).length}개 (신규 포함)`);

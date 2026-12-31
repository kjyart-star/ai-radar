/* AI 레이더 — 「AI 게임」 화면의 뉴스 수집 (의존성 없음, Node 20+)
 *
 * 구글 뉴스 RSS 검색 결과의 제목·링크·매체·날짜·대표 이미지 주소만 data/game-news.json 에 담는다.
 * 본문·요약은 저장하지 않는다. 원문 주소 해석과 og:image 방식은 collect-feeds.mjs 와 같다
 * (그 파일은 불러오면 전체 수집이 돌아서 필요한 함수만 옮겨 왔다).
 * 결과가 0건이면 기존 파일을 두고, 목록이 같으면 다시 쓰지 않는다. 항상 exit 0.
 */
import { writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "game-news.json");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const QUERIES = [
  '"AI" 게임 개발 1인 when:30d',
  '생성형 AI 게임 제작 when:14d',
  'AI로 만든 게임 스팀 when:30d',
  '바이브코딩 게임 when:30d',
  'AI 인디게임 개발자 인터뷰 when:30d',
  'AI 게임 엔진 유니티 언리얼 when:14d',
];
const MAX_ITEMS = 24, PER_SOURCE = 3, MAX_AGE_DAYS = 30, PARALLEL = 4;

const GAME_RE = /게임|게이밍|스팀(?!다리미|청소)|유니티|언리얼|인디(?!아|애|고|언|케)/;
const AI_RE = /(^|[^A-Za-z])AI(?![A-Za-z])|인공지능|생성형|바이브\s?코딩|챗\s?GPT|\bLLM\b/i;
/* 홍보성·무관 기사 */
const SKIP_RE = /모집|교육|수강|캠프|아카데미|인재 ?(양성|육성)|전교생|MOU|협약|주가|특징주|증시|목표가|상한가|급등|급락|[강약]세|투자의견|초등|중학|고등학|고교|대학|학과|특강|\d+호 게임|기술 고도화|[\[［](인사|부고|포토)[\]］]/i;
/* 개인 블로그·게시판·기계번역 모음은 기사로 보지 않는다 */
const SKIP_SOURCE_RE = /^(note|brunch|브런치|갤러리|Vietnam\.vn)$/i;

async function fetchText(url, { method = "GET", body = null, headers = {} } = {}) {
  const r = await fetch(url, {
    method, body, redirect: "follow", signal: AbortSignal.timeout(12000),
    headers: { "user-agent": UA, "accept-language": "ko,en;q=0.8", ...headers },
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return await r.text();
}

function entities(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function tag(block, name) {
  const m = block.match(new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + name + ">", "i"));
  return m ? entities(m[1]).replace(/\s+/g, " ").trim() : "";
}

async function search(q) {
  const xml = await fetchText("https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=ko&gl=KR&ceid=KR:ko");
  return (xml.match(/<item>[\s\S]*?<\/item>/g) || []).map((b) => {
    let title = tag(b, "title"), source = tag(b, "source");
    const tail = " - " + source;
    if (source && title.endsWith(tail)) title = title.slice(0, -tail.length).trim();
    /* 매체가 깨진 채로 보낸 제목(「hellip; … br / : 게임」) 정리 */
    title = title.replace(/&?hellip;/g, "…").replace(/\s*<?br \/>?( : .*)?/g, " ").trim();
    const d = new Date(tag(b, "pubDate"));
    return { title, url: tag(b, "link"), source, date: isNaN(d) ? "" : d.toISOString() };
  });
}

/* 구글 뉴스 주소 → 원문 주소 (batchexecute) */
async function resolveGoogleNewsUrl(gnUrl) {
  const html = await fetchText(gnUrl);
  const sig = (html.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts  = (html.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  const id  = (html.match(/data-n-a-id="([^"]+)"/) || [])[1];
  if (!sig || !ts || !id) throw new Error("서명/타임스탬프 없음");
  const inner = JSON.stringify(["garturlreq",
    [["X", "X", ["X", "X"], null, null, 1, 1, "US:en", null, 1, null, null, null, null, null, 0, 1],
      "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, ts, sig]);
  const body = "f.req=" + encodeURIComponent(JSON.stringify([[["Fbv4je", inner, null, "generic"]]]));
  const bt = await fetchText("https://news.google.com/_/DotsSplashUi/data/batchexecute",
    { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" } });
  const w = bt.match(/\[\s*"wrb\.fr"\s*,\s*"Fbv4je"\s*,\s*("(?:[^"\\]|\\.)*")/);
  const arr = JSON.parse(JSON.parse(w[1]));
  if (arr[0] !== "garturlres" || !/^https?:\/\//.test(arr[1])) throw new Error("원문 주소 없음");
  return arr[1];
}

/* 기사 페이지의 og:image(없으면 twitter:image). https 이고 실제 이미지일 때만 */
async function ogImage(pageUrl) {
  const html = await fetchText(pageUrl);
  const pick = (re) => (html.match(re) || [])[1] || "";
  let img = pick(/<meta[^>]+property=["']og:image(?::url)?["'][^>]+content=["']([^"']+)["']/i)
        ||  pick(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::url)?["']/i)
        ||  pick(/<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i)
        ||  pick(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i);
  img = entities(img.trim());
  if (!img) return "";
  img = new URL(img, pageUrl).href.replace(/^http:\/\//i, "https://");
  if (!img.startsWith("https://") || /logo|no[-_]?image|default/i.test(img)) return "";
  /* HEAD 는 일부 언론사 CDN 이 404 를 줘서 GET 의 헤더만 본다.
     게임메카는 webp 를 octet-stream 으로 내려 확장자로도 인정한다. */
  const r = await fetch(img, { signal: AbortSignal.timeout(10000) });
  if (r.body) await r.body.cancel();
  const ct = r.headers.get("content-type") || "";
  return r.ok && (/^image\//i.test(ct) || /octet-stream/i.test(ct) && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(img)) ? img : "";
}

/* 같은 사건 판정: 흔한 단어를 뺀 제목 단어가 절반 가까이 겹치면 같은 기사로 본다(조사 차이는 앞부분 일치로 흡수) */
const COMMON = /^(ai|게임|게임을|게임의|개발|제작|인공지능|생성형|활용|시대|만든|만드는|출시|공개)$/;
function tokens(t) {
  return [...new Set(t.toLowerCase().split(/[^가-힣a-z0-9]+/).filter((w) => w.length >= 2 && !COMMON.test(w)))];
}
function sameStory(a, b) {
  const x = tokens(a), y = tokens(b);
  const hit = x.filter((w) => y.some((v) => v.startsWith(w) || w.startsWith(v))).length;
  return hit >= 3 && hit / Math.min(x.length, y.length) >= 0.4 || hit >= 2 && hit / Math.min(x.length, y.length) >= 0.6;
}
const keyOf = (x) => x.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/* 날짜별 보관함. 화면 목록(24건)에서 밀려난 기사도 남긴다. 한 번 담은 기사는 기간이 지날 때까지 빼지 않는다 */
const ARCHIVE = join(dirname(OUT), "game-news-archive.json");
const ARCHIVE_DAYS = 180, DAY_MAX = 10, DAY_PER_SOURCE = 2, RESOLVE_MAX = 80;
const kstDay = (iso) => new Date(Date.parse(iso) + 324e5).toISOString().slice(0, 10);

async function updateArchive(items, sorted) {
  let old = [];
  try { old = JSON.parse(readFileSync(ARCHIVE, "utf8")).items || []; } catch { /* 첫 실행 */ }
  const since = Date.now() - ARCHIVE_DAYS * 864e5;
  const list = old.filter((x) => Date.parse(x.date) >= since);
  const keys = new Set(list.map(keyOf));
  const add = (x, always) => {
    if (keys.has(keyOf(x))) return;
    const day = list.filter((y) => kstDay(y.date) === kstDay(x.date));
    if (!always && (day.length >= DAY_MAX || day.filter((y) => y.source === x.source).length >= DAY_PER_SOURCE ||
      list.some((y) => Math.abs(Date.parse(y.date) - Date.parse(x.date)) < 3 * 864e5 && sameStory(x.title, y.title)))) return;
    keys.add(keyOf(x));
    list.push({ title: x.title, url: x.url, source: x.source, date: x.date });
  };
  items.forEach((x) => add(x, true));
  sorted.forEach((x) => add(x, false));
  list.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));

  const todo = list.filter((x) => new URL(x.url).hostname === "news.google.com").slice(0, RESOLVE_MAX);
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < todo.length) {
      const it = todo[next++];
      try { it.url = await resolveGoogleNewsUrl(it.url); } catch { /* 구글 뉴스 주소 유지 */ }
    }
  }));
  console.log(`  보관함 ${list.length}건 · ${new Set(list.map((x) => kstDay(x.date))).size}일치`);
  if (JSON.stringify(list) === JSON.stringify(old)) return;
  writeFileSync(ARCHIVE, '{"items":[\n' + list.map((x) => JSON.stringify(x)).join(",\n") + "\n]}\n");
}

async function main() {
  let prev = [];
  try { prev = JSON.parse(readFileSync(OUT, "utf8")).items || []; } catch { /* 첫 실행 */ }

  const fresh = [];
  const results = await Promise.allSettled(QUERIES.map(search));
  results.forEach((r, i) => {
    if (r.status === "fulfilled") fresh.push(...r.value);
    else console.log("  ! 검색 실패: " + QUERIES[i] + " — " + r.reason.message);
  });
  if (!fresh.length) return console.log("  검색 결과 0건 — 기존 파일 유지");

  /* 이전 수집분을 뒤에 합친다. 이미 받은 원문 주소·이미지를 다시 쓴다 */
  const known = new Map(prev.map((x) => [keyOf(x), x]));
  const pool = new Map();
  for (const x of [...fresh, ...prev]) if (!pool.has(keyOf(x))) pool.set(keyOf(x), known.get(keyOf(x)) || x);

  const since = Date.now() - MAX_AGE_DAYS * 864e5;
  const items = [], perSource = {};
  const sorted = [...pool.values()]
    .filter((x) => /^https?:\/\//.test(x.url) && Date.parse(x.date) >= since)
    .filter((x) => GAME_RE.test(x.title) && AI_RE.test(x.title) && !SKIP_RE.test(x.title) && !SKIP_SOURCE_RE.test(x.source))
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  for (const x of sorted) {
    if (items.length >= MAX_ITEMS) break;
    if ((perSource[x.source] || 0) >= PER_SOURCE || items.some((y) => sameStory(x.title, y.title))) continue;
    perSource[x.source] = (perSource[x.source] || 0) + 1;
    items.push({ ...x });
  }
  if (!items.length) return console.log("  거른 뒤 0건 — 기존 파일 유지");

  const todo = items.filter((x) => new URL(x.url).hostname === "news.google.com");
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < todo.length) {
      const it = todo[next++];
      try {
        it.url = await resolveGoogleNewsUrl(it.url);
        const img = await ogImage(it.url);
        if (img) it.image = img;
      } catch { /* 구글 뉴스 주소 유지 또는 이미지 생략 */ }
    }
  }));

  const solved = items.filter((x) => new URL(x.url).hostname !== "news.google.com").length;
  console.log(`  게임 뉴스 ${items.length}건 · 원문 주소 ${solved}건 · 이미지 ${items.filter((x) => x.image).length}건`);
  await updateArchive(items, sorted);
  if (JSON.stringify(items) === JSON.stringify(prev)) return console.log("  변화 없음 — 다시 쓰지 않음");
  writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), items }, null, 2) + "\n");
}

main().catch((e) => console.log("  ! 게임 뉴스 수집 실패: " + e.message));

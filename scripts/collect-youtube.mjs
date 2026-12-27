/* AI 레이더 — 유튜브 자체수집기 (의존성 없음, Node 20+ 내장 fetch)
 *
 * 왜 이 파일이 있나:
 *   유튜브 화면(renderYoutube)은 그동안 관리시스템 수신부(fetchAiVideos)에서 목록을 받았다.
 *   그런데 그 목록이 거의 회전을 안 해서 매일 같은 영상만 떴다. 그래서 AI 레이더가
 *   직접 채널 RSS(피드)로 최신 업로드를 받아 매일 신선한 목록을 만든다. 공모전 자체수집과
 *   같은 방향(관리시스템 의존 제거).
 *
 * 방식:
 *   채널 RSS = https://www.youtube.com/feeds/videos.xml?channel_id=<UC...>
 *   → 그 채널 최신 ~15개 업로드(Atom <entry>). 키 불필요, CORS 무관(빌드타임 Node fetch).
 *   조회수는 RSS 에 없다 — 넣지 않는다(published 로 충분). 썸네일은 영상ID 로 주소가 정해진다.
 *
 * 원칙(collect-feeds.mjs 와 동일):
 *   - 채널 하나가 죽어도 나머지는 수집한다 (각각 try/catch)
 *   - 수집 0건이면 기존 파일을 덮어쓰지 않는다 (빈 배열로 덮으면 "없어졌다"고 오해한다)
 *   - 결과 JSON 에 generated(ISO) 를 넣는다. 비밀값을 쓰지 않는다(공개 엔드포인트뿐)
 */

import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data");
const UA = "Mozilla/5.0 (compatible; ai-radar-bot/1.0; +https://ai-radar.kr/)";
const NOW = new Date().toISOString();

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 채널 시드 ----------
 * channelId 는 스크립트가 매번 해석하면 느리므로 값으로 박아 둔다(1회용 해석은 개발 때 끝냄).
 * 주석에 채널 이름을 남긴다. 새 채널을 넣을 땐 여기 한 줄만 추가하면 된다.
 */

/* News 군 — AI 뉴스/정보 채널 (AI 소식·모델 발표·연구 해설 위주. 영상 창작 채널 아님)
   channelId 는 각 채널 페이지의 <link rel="canonical" .../channel/UC...> 로 해석·검증했다. */
const NEWS_CHANNELS = [
  ["Matthew Berman", "UCawZsQWqfGSbCI5yjkdVkTA"],
  ["Wes Roth", "UCqcbQf6yw5KzRoDDcZ_wBSw"],
  ["The AI Advantage", "UCHhYXsLBEVVnbvsq57n1MTQ"],
  ["TheAIGRID", "UCbY9xX3_jW5c2fjlZVBI4cg"],
  ["AI Explained", "UCNJ1Ymd5yFuUPtn21xtRbbw"],
  ["Matt Wolfe", "UChpleBmo18P08aKCIgti38g"],
  ["bycloud", "UC6r0JH23PKZfogSwn2Q-oMw"],
  ["Two Minute Papers", "UCbfYPyITQ-7l4upoX8nvctg"],
  ["안될공학", "UCeN2YeJcBCRJoXgzF_OU3qw"],   /* 국내 AI/테크 뉴스 */
];

/* Vibe 군 — AI 코딩/바이브코딩 채널 */
const VIBE_CHANNELS = [
  ["IndyDevDan", "UC_x36zCEGilGpB1m-V4gmjg"],
  ["Cole Medin", "UCMwVTLZIRRUyyVrkjDpn4pA"],
  ["Volo Builds", "UCBr1IoxBAF9RDPdTzb6459g"],
  ["AI Jason", "UCrXSVX9a1mj8l0CMLwKgMVw"],
  ["Riley Brown", "UCMcoud_ZW7cfxeIugBflSBw"],
  ["Greg Isenberg", "UCPjNBjflYl0-HQtUvOx0Ibw"],
  ["조코딩 JoCoding", "UCQNE2JmbasNYbjGAcuBiRRg"],
];

/* AI Game 군 — AI 로 게임을 만드는 영상만. 제목에 게임 계열 + AI 계열 단어가 둘 다 있어야 한다.
   세 번째 값 "game" 은 채널 자체가 AI 전문이라 게임 계열 단어만 요구하는 채널이다. */
const GAME_CHANNELS = [
  ["AZTechnology", "UCpp1xltFiMwO1BHTHwuS7UA", "game"],          /* AI 전문 */
  ["채솔", "UCs6MvlQrYQkIh39fSYRZa0g"],
  ["MGD - Midnight Game Devs", "UCZ9C6BKbfzQPmSETn191jRA"],
  ["Chong-U — AI Oriented Dev", "UCE4PyAWiZ5gdPVFxDe4lLPQ", "game"],  /* AI 전문 */
  ["Stefan 3D AI", "UCRW08KcTVjXEmBzBsVl7XjA", "game"],           /* AI 전문 */
  ["Can It Code?", "UC1nYVdCZZr7XgeKlXEXAIww", "game"],           /* AI 전문 */
  ["Easy AI Coding", "UCXjJHDUDF8vWVHiFq91qyfg"],
  ["Code Monkey", "UCFK6NCbuCIVzA6Yj1G_ZqCg"],
];

const NEWS_CAP = 40;   /* 각 군 상위 N */
const VIBE_CAP = 40;
const GAME_CAP = 30;

const GAME_WORD = /게임|game|unity|unreal|godot|roblox|로블록스|유니티|언리얼/i;
/* "AI" 는 앞뒤가 영문자가 아닐 때만(rain·said 제외). #aigame 류 해시태그는 따로 받는다. */
const AI_WORD = /(?<![a-z])AI(?![a-z])|aigame|GPT|Claude|클로드|Cursor|Copilot|바이브|vibe[ -]?cod|LLM|생성형|agent/i;
/* "game changer" 처럼 게임 제작과 무관한 관용구는 게임 단어로 치지 않는다 */
const GAME_IDIOM = /game[ -]?chang\w*|chang\w+ the game|end[ -]?game|게임 ?체인저/gi;

function isAiGame(title, need) {
  const t = String(title || "").replace(GAME_IDIOM, " ");
  return GAME_WORD.test(t) && (need === "game" || AI_WORD.test(t));
}

/* ---------- 공통 ---------- */

async function getOnce(url, { timeout = 45000, headers = {} } = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, {
      signal: ac.signal,
      redirect: "follow",
      headers: { "user-agent": UA, accept: "application/atom+xml, application/xml, text/xml, */*", ...headers },
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}
/* 유튜브 feeds 엔드포인트는 요청이 몰리면 404/500 을 간헐적으로 뱉는다(채널ID 는 멀쩡).
   지수 백오프로 몇 번 재시도한다 — 그러면 대부분 200 으로 돌아온다. */
async function get(url, opts) {
  const delays = [1000, 3000, 9000];
  let last;
  for (let i = 0; i <= delays.length; i++) {
    try {
      return await getOnce(url, opts);
    } catch (e) {
      last = e;
      if (i < delays.length) await sleep(delays[i]);
    }
  }
  throw last;
}

/* 쇼츠 판별: /shorts/<id> 를 리다이렉트 따라가지 않고 HEAD 로 친다.
   롱폼이면 유튜브가 /watch 로 303 리다이렉트, 쇼츠면 그 자리(200)로 응답한다.
     → status 200 = 쇼츠(제외),  303 = 롱폼(유지).
   판별 요청이 실패(네트워크/타임아웃)하면 '유지'로 본다 — 에러로 롱폼까지 과다 제외하지 않는다. */
async function isShort(videoId, { timeout = 15000 } = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch("https://www.youtube.com/shorts/" + videoId, {
      method: "HEAD",
      redirect: "manual",
      signal: ac.signal,
      headers: { "user-agent": UA },
    });
    return r.status === 200;   /* 200 이면 쇼츠 */
  } catch (e) {
    return false;              /* 판별 실패 → 유지 */
  } finally {
    clearTimeout(t);
  }
}

function unwrapCdata(s) {
  return String(s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}
function entities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function decode(s) {
  return entities(unwrapCdata(s ?? "")).replace(/\s+/g, " ").trim();
}
function tag(block, name) {
  const m = block.match(new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + name + ">", "i"));
  return m ? m[1] : "";
}
function isoDate(s) {
  const d = new Date(String(s || "").trim());
  return isNaN(d) ? "" : d.toISOString();
}

/* 유튜브 채널 Atom 피드의 <entry> 를 우리 카드 모양으로 뽑는다.
   각 entry: <yt:videoId>, <title>, <link rel="alternate" href>, <published>. */
function parseChannelFeed(xml, channelName) {
  const feedTitle = decode(tag(xml, "title")) || channelName;   /* 피드 상단 title = 채널명 */
  const out = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const vid = decode(tag(block, "yt:videoId"));
    if (!vid) continue;
    const title = decode(tag(block, "title"));
    const published = isoDate(tag(block, "published"));
    out.push({
      title: title,
      url: "https://www.youtube.com/watch?v=" + vid,
      videoId: vid,
      channel: channelName || feedTitle,
      published: published,
      thumbnail: "https://i.ytimg.com/vi/" + vid + "/mqdefault.jpg",
    });
  }
  return out;
}

/* ---------- 대체 경로: 채널 "동영상" 탭 HTML ----------
 * RSS 가 끝내 실패하면(Actions 에서 503) 채널 페이지에 실린 ytInitialData 에서 최신 영상을 뽑는다.
 * 키가 필요 없다. 게시일은 "2 days ago" 같은 상대 표기뿐이라 어림값(approx)이다. */
const UNIT_MS = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 };

function parseChannelPage(html, channelName) {
  const m = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!m) return [];
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== "object") return;
    const v = o.lockupViewModel;
    if (v && /^[\w-]{11}$/.test(v.contentId || "")) {
      const meta = v.metadata?.lockupMetadataViewModel;
      const parts = (meta?.metadata?.contentMetadataViewModel?.metadataRows || []).flatMap((r) => r.metadataParts || []);
      const ago = parts.map((p) => String(p.accessibilityLabel || p.text?.content || "").match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/)).find(Boolean);
      /* 게시 시점이 없는 것(예정·라이브·회원 전용)은 정렬할 수 없어 뺀다 */
      if (ago && meta.title?.content) out.push({
        title: meta.title.content,
        url: "https://www.youtube.com/watch?v=" + v.contentId,
        videoId: v.contentId,
        channel: channelName,
        published: new Date(Date.now() - ago[1] * UNIT_MS[ago[2]]).toISOString(),
        thumbnail: "https://i.ytimg.com/vi/" + v.contentId + "/mqdefault.jpg",
        approx: true,
      });
      return;
    }
    Object.values(o).forEach(walk);
  })(JSON.parse(m[1]));
  return out.slice(0, 15);
}

async function fetchChannel(name, cid) {
  try {
    const xml = await get("https://www.youtube.com/feeds/videos.xml?channel_id=" + cid);
    return { got: parseChannelFeed(xml, name), via: "RSS" };
  } catch (e) {
    const html = await getOnce("https://www.youtube.com/channel/" + cid + "/videos",
      { headers: { accept: "text/html", "accept-language": "en-US,en", cookie: "SOCS=CAI" } });
    const got = parseChannelPage(html, name);
    if (!got.length) throw new Error(e.message + " · 채널 페이지에서도 0개");
    return { got, via: "채널 페이지, RSS " + e.message };
  }
}

/* pool: 받은 피드 항목을 (자르기 전에) 모아 두는 배열 — game 군이 재사용한다.
   seed: 처음부터 후보에 넣을 항목. 채널에 세 번째 값이 있거나 game 군이면 제목 필터를 건다. */
async function collectGroup(label, channels, cap, { pool, seed = [], filter = false } = {}) {
  log("[" + label + "]");
  const items = [...seed];
  let okCh = 0;
  for (let idx = 0; idx < channels.length; idx++) {
    const [name, cid, need] = channels[idx];
    if (idx > 0) await sleep(1500);   /* 연속 요청 사이 간격 — feeds 엔드포인트 rate-limit 완화 */
    try {
      const { got, via } = await fetchChannel(name, cid);
      if (got.length) okCh++;
      for (const g of got) {
        if (pool) pool.push(g);
        if (!filter || isAiGame(g.title, need)) items.push({ ...g });
      }
      log("  · " + name + ": " + got.length + "개 (" + via + ")");
    } catch (e) {
      log("  ! " + name + ": 실패 (" + e.message + ")");
    }
  }
  /* 최신 업로드순 정렬 → videoId 중복 제거 → 쇼츠 제외 → 상위 cap.
     최신순으로 cap 을 채울 때까지만 쇼츠 판별을 돌려 요청 수를 줄인다. */
  items.sort((a, b) => String(b.published || "").localeCompare(String(a.published || "")));
  const seen = new Set();
  const dedup = [];
  let shorts = 0;
  for (const it of items) {
    if (seen.has(it.videoId)) continue;
    seen.add(it.videoId);
    if (await isShort(it.videoId)) { shorts++; continue; }
    dedup.push(it);
    await sleep(120);   /* 쇼츠 판별 요청 간 간격 */
    if (dedup.length >= cap) break;
  }
  log("  = " + label + ": 채널 " + okCh + "/" + channels.length + " · 영상 " + dedup.length + "개 (쇼츠 " + shorts + "개 제외)");
  return dedup;
}

/* 수집 0건이면 기존 파일을 덮어쓰지 않는다 */
function save(name, payload, count) {
  if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });
  const path = join(DATA, name);
  if (!count) {
    log("  ! " + name + ": 수집 0건 — 기존 파일을 유지한다 (덮어쓰지 않음)");
    return false;
  }
  writeFileSync(path, JSON.stringify(payload, null, 1) + "\n", "utf8");
  log("  ✓ " + name + ": news " + payload.news.length + " · vibe " + payload.vibe.length + " · game " + payload.game.length);
  return true;
}

/* 기존 youtube.json 을 읽는다(없거나 깨지면 빈 값). */
function readExisting() {
  try { return JSON.parse(readFileSync(join(DATA, "youtube.json"), "utf8")); }
  catch (e) { return {}; }
}
/* 새 수집과 기존 목록을 videoId 로 합친다(새 것 우선), 최신 업로드순 정렬, cap 로 자른다.
   ⚠️ 깃허브 액션 IP 에서는 유튜브가 채널 RSS 를 자주 막아 일부(심하면 0)만 온다.
   그때 빈 결과로 덮으면 좋은 목록이 통째로 사라진다 — 그래서 항상 기존 것과 합쳐,
   한 군이 0건이 와도 기존 목록은 그대로 남고, 새로 온 것만 위에 얹힌다. */
function mergeGroup(fresh, old, cap) {
  const seen = {}, out = [];
  /* 채널 페이지에서 온 어림 게시일은 기존에 RSS 로 받은 정확한 값이 있으면 그것으로 되돌린다 */
  const known = new Map((old || []).map((it) => [it.videoId, it.published]));
  (fresh || []).forEach(function (it) {
    if (it.approx) { it.published = known.get(it.videoId) || it.published; delete it.approx; }
  });
  (fresh || []).concat(old || []).forEach(function (it) {
    const id = it && it.videoId;
    if (!id || seen[id]) return;
    seen[id] = 1; out.push(it);
  });
  out.sort(function (a, b) { return String(b.published || "").localeCompare(String(a.published || "")); });
  return out.slice(0, cap);
}

/* ---------- 죽은 영상 정리 ----------
 * 병합은 videoId 로 기존 목록을 합치므로, 한번 들어온 영상은 유튜브에서 지워져도 남는다.
 * 저장 직전에 각 영상이 살아 있는지 oembed 로 확인해 지운다.
 *   - oembed 200                → 살아 있음(유지)
 *   - oembed 401·403·404         → 삭제·비공개·임베드 불가(제거)
 *   - 그 밖(네트워크·타임아웃·429·5xx) → 판정 불가(유지). 썸네일이 404 일 때만 제거.
 * 안전장치: 검사 대상의 절반 이상이 제거로 나오면 차단(IP 막힘 등)으로 보고 이번 회차는 아무것도 지우지 않는다.
 */
const CHECK_CONC = 5;        /* 동시 요청 수 */
const CHECK_TIMEOUT = 8000;  /* 요청마다 타임아웃 */

async function probeStatus(url, method) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), CHECK_TIMEOUT);
  try {
    const r = await fetch(url, { method: method, redirect: "follow", signal: ac.signal, headers: { "user-agent": UA } });
    return r.status;
  } catch (e) {
    return 0;                  /* 0 = 판정 불가 */
  } finally {
    clearTimeout(t);
  }
}

async function verdict(videoId) {
  const oe = await probeStatus("https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=" + videoId + "&format=json", "GET");
  if (oe === 200) return "alive";
  if (oe === 401 || oe === 403 || oe === 404) return "dead";
  const th = await probeStatus("https://i.ytimg.com/vi/" + videoId + "/mqdefault.jpg", "HEAD");
  return th === 404 ? "dead" : "unknown";
}

async function pruneGroups(groups) {
  const ids = [];
  const seen = new Set();
  for (const g of ["news", "vibe", "game"]) {
    for (const it of groups[g] || []) {
      if (it && it.videoId && !seen.has(it.videoId)) { seen.add(it.videoId); ids.push(it.videoId); }
    }
  }
  if (!ids.length) return groups;

  const results = new Array(ids.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CHECK_CONC, ids.length) }, async () => {
    while (next < ids.length) {
      const k = next++;
      results[k] = await verdict(ids[k]);
    }
  }));

  const dead = new Set(ids.filter((_, k) => results[k] === "dead"));
  const unknown = results.filter((v) => v === "unknown").length;
  log("  · 생존 검사: " + ids.length + "개 · 살아 있음 " + results.filter((v) => v === "alive").length
    + " · 제거 대상 " + dead.size + " · 판정 불가(유지) " + unknown);

  if (!dead.size) return groups;
  if (dead.size * 2 >= ids.length) {
    log("  ! 안전장치: 검사 " + ids.length + "개 중 " + dead.size + "개가 제거 판정 — 차단으로 보고 이번 회차는 아무것도 지우지 않는다");
    return groups;
  }

  const removed = [];
  const keep = (g) => (groups[g] || []).filter((it) => {
    if (!it || !dead.has(it.videoId)) return true;
    removed.push(it);
    return false;
  });
  const out = { news: keep("news"), vibe: keep("vibe"), game: keep("game") };
  const uniq = new Map(removed.map((it) => [it.videoId, it]));
  for (const it of uniq.values()) log("    - 제거 " + it.videoId + " · " + it.title);
  log("  ✂ 죽은 영상 " + uniq.size + "개 제거");
  return out;
}

/* ---------- main ---------- */

async function main() {
  const pool = [];
  const news = await collectGroup("News", NEWS_CHANNELS, NEWS_CAP, { pool });
  const vibe = await collectGroup("Vibe", VIBE_CHANNELS, VIBE_CAP, { pool });
  const seed = pool.filter((it) => isAiGame(it.title)).map((it) => ({ ...it }));
  const game = await collectGroup("Game", GAME_CHANNELS, GAME_CAP, { seed, filter: true });
  const old = readExisting();
  const mNews = mergeGroup(news, old.news, NEWS_CAP);
  const mVibe = mergeGroup(vibe, old.vibe, VIBE_CAP);
  const mGame = mergeGroup(game, old.game, GAME_CAP);
  log("  · 병합: news " + news.length + "→" + mNews.length + " · vibe " + vibe.length + "→" + mVibe.length
    + " · game " + game.length + "→" + mGame.length);
  const pruned = await pruneGroups({ news: mNews, vibe: mVibe, game: mGame });
  save("youtube.json", { generated: NOW, news: pruned.news, vibe: pruned.vibe, game: pruned.game },
    pruned.news.length + pruned.vibe.length + pruned.game.length);
}

/* node scripts/collect-youtube.mjs prune — 수집 없이 기존 youtube.json 의 죽은 영상만 정리한다 */
async function pruneOnly() {
  const old = readExisting();
  log("[prune] 기존 목록 검사: news " + (old.news || []).length + " · vibe " + (old.vibe || []).length
    + " · game " + (old.game || []).length);
  const pruned = await pruneGroups({ news: old.news || [], vibe: old.vibe || [], game: old.game || [] });
  save("youtube.json", { generated: NOW, news: pruned.news, vibe: pruned.vibe, game: pruned.game },
    pruned.news.length + pruned.vibe.length + pruned.game.length);
}

(process.argv[2] === "prune" ? pruneOnly() : main()).catch((e) => {
  log("치명적 오류:", e);
  process.exit(1);
});

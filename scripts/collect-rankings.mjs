/* AI 레이더 — AI 순위 보드 수집기 (의존성 없음, Node 20+ 내장 fetch)
 *
 * data/rankings.json 의 보드 8개를 갱신한다.
 *   chat·image·video : LMArena 공개 데이터셋(CC BY 4.0)의 latest 분할, category = overall
 *                      (Hugging Face datasets-server JSON, 키 불필요)
 *   opensource       : GitHub 검색 API — AI 토픽 저장소를 합쳐 스타 순 (GITHUB_TOKEN 은 있으면 사용)
 *   game             : itch.io 「AI Assisted」 태그(제작자가 AI 사용을 표시) 인기 게임 공개 RSS — 점수 없이 순위만
 *   cookiemusic      : 쿠키뮤직 공개 차트 페이지(로그인·키 불필요)에 실린 일간 차트 데이터
 *   steamindie·all   : 스팀 한국 상점 인기 판매(인디 태그·전체) 중 상점 페이지에서 AI 사용을 공개한 게임 — 점수 없이 순위만
 *
 * 원칙:
 *   - 보드 하나가 실패하거나 8개 미만·비정상 값이면 그 보드는 기존 값을 둔다 (exit 0)
 *   - 같은 이름의 항목은 손으로 넣은 필드를 유지하고 순위·점수만 바꾼다
 *   - 내용이 같으면 파일을 다시 쓰지 않는다. updatedAt 은 실제로 바뀐 날만 갱신
 */

import { writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "rankings.json");
const UA = "Mozilla/5.0 (compatible; ai-radar-bot/1.0; +https://ai-radar.kr/)";
const TOP = 8;
const NEW_TOP = 10; /* game·cookiemusic 은 10개까지 담는다 */

/* 보드 key → 데이터셋 config. 대화는 스타일 컨트롤 적용본이다. */
const ARENA = { chat: "text_style_control", image: "text_to_image", video: "text_to_video" };
const TOPICS = ["ai", "llm", "ai-agents"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, headers = {}, type = "json") {
  const delays = [3000, 10000, 30000];
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r[type]();
    } catch (e) {
      if (i >= delays.length) throw e;
      await sleep(delays[i]);
    }
  }
}

/* latest 분할은 category 별로 묶여 있다. overall 묶음이 끝날 때까지만 100행씩 읽는다. */
async function arena(config) {
  const base = "https://datasets-server.huggingface.co/rows?dataset=lmarena-ai/leaderboard-dataset" +
    `&config=${config}&split=latest&length=100`;
  const rows = [];
  let done = false;
  for (let page = 0; page < 20 && !done; page++) {
    const j = await get(`${base}&offset=${page * 100}`);
    const all = (j.rows || []).map((x) => x.row);
    rows.push(...all.filter((x) => x.category === "overall"));
    done = (page + 1) * 100 >= j.num_rows_total ||
      (rows.length > 0 && all[all.length - 1]?.category !== "overall");
  }
  if (!done) throw new Error("overall 묶음을 끝까지 읽지 못함");

  const asOf = rows.map((x) => x.leaderboard_publish_date).sort().pop();
  const items = rows
    .filter((x) => x.leaderboard_publish_date === asOf)
    .sort((a, b) => a.rank - b.rank || b.rating - a.rating)
    .slice(0, TOP)
    .map((x) => ({
      name: x.model_name,
      org: x.organization,
      score: typeof x.rating === "number" ? Math.round(x.rating * 10) / 10 : NaN,
    }));
  return { asOf, items, valid: (s) => s > 500 && s < 3000 };
}

async function github(today) {
  const headers = { accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const repos = new Map();
  for (const t of TOPICS) {
    const j = await get(`https://api.github.com/search/repositories?q=topic:${t}&sort=stars&order=desc&per_page=20`, headers);
    if (j.incomplete_results || (j.items || []).length < TOP) throw new Error(`topic:${t} 검색 결과가 불완전함`);
    for (const r of j.items) repos.set(r.full_name, r);
  }
  const items = [...repos.values()]
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, TOP)
    .map((r) => ({ name: r.full_name, org: r.owner?.login, score: r.stargazers_count, url: r.html_url }));
  return { asOf: today, items, valid: (s) => Number.isInteger(s) && s > 0 };
}

const xmlText = (s = "") => s.replace(/^<!\[CDATA\[|\]\]>$/g, "")
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").trim();

async function itch(today) {
  const xml = await get("https://itch.io/games/tag-ai-generated.xml", {}, "text");
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, NEW_TOP).map(([, x]) => {
    const tag = (t) => xmlText(x.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1]);
    const url = tag("link");
    /* 제작자는 주소의 하위 도메인이다. */
    const image = tag("imageurl") || x.match(/<img[^>]+src="(https:[^"]+)"/)?.[1] || undefined;
    return { name: tag("plainTitle"), org: url.match(/^https:\/\/([a-z0-9_-]+)\.itch\.io\//i)?.[1], url, image };
  });
  return { asOf: today, items, valid: (s) => s === undefined };
}

/* 차트 페이지의 Next.js 서버 렌더 데이터에서 initialChartItems 배열만 꺼낸다. */
async function cookiemusic() {
  const html = await get("https://cookieplay.app/music/charts", {}, "text");
  const flight = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1])).join("");
  const key = '"initialChartItems":';
  const start = flight.indexOf(key) + key.length;
  if (start < key.length) throw new Error("차트 데이터를 찾지 못함");
  /* 배열 끝 위치를 모르므로 「]」 마다 파싱해 본다. */
  let rows;
  for (let end = flight.indexOf("]", start); !rows && end >= 0; end = flight.indexOf("]", end + 1)) {
    try { rows = JSON.parse(flight.slice(start, end + 1)); } catch { /* 아직 배열 중간 */ }
  }
  if (!rows?.length) throw new Error("차트가 비어 있음");
  const items = rows.sort((a, b) => a.rank - b.rank).slice(0, NEW_TOP).map((x) => ({
    name: x.track?.title,
    org: x.track?.album?.artist?.name,
    score: x.play_count,
    url: `https://cookieplay.app/music/tracks/${x.track_id}`,
    image: x.track?.album?.cover_url || undefined,
  }));
  return { asOf: rows[0].period_date, items, valid: (s) => Number.isInteger(s) && s >= 0 };
}

/* 스팀: 인기 판매 순서대로 상점 페이지를 읽어 AI 사용을 공개한 게임만 추린다. */
const STEAM = "https://store.steampowered.com";
const STEAM_LIST = "filter=topsellers&category1=998&cc=kr&l=korean";
const STEAM_COOKIE = "birthtime=315532801; lastagecheckage=1-0-1980; mature_content=1; wants_mature_content=1";
const ADULT = /hentai|nsfw|sexual content|nudity|adult only/i;

/* 429·403 은 다시 두드리지 않고 그 보드를 포기한다. */
async function steamGet(url, type) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, cookie: STEAM_COOKIE }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { blocked: r.status === 429 || r.status === 403 });
      return await r[type]();
    } catch (e) {
      if (e.blocked || i >= 1) throw e;
      await sleep(2000);
    }
  }
}

/* 공개문의 모든 문장이 「AI 를 쓰지 않았다」일 때만 참. */
const deniesAi = (text) => text.split(/[.!\n]+/).map((s) => s.trim()).filter(Boolean).every((s) =>
  !/\b(but|except|however|only|other than)\b/i.test(s) &&
  /\b(no|not|never)\b[^,;]*\b(ai|artificial|generative)\b|\b(ai|artificial)\b[^,;]*\b(not|never)\b[^,;]*\bused\b|\b(do|does|did)(n't| not) use\b/i.test(s));

async function steamApp(id) {
  const html = await steamGet(`${STEAM}/app/${id}/?l=english&cc=kr`, "text");
  const clean = (s = "") => xmlText(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t\r]+/g, " ");
  const ai = clean(html.match(/AI Generated Content Disclosure<\/h2>[\s\S]*?<i>([\s\S]*?)<\/i>/)?.[1]);
  if (!ai || deniesAi(ai)) return { skip: ai ? "AI 미사용 공개" : "", ai };
  if (/game_area_(dlc|soundtrack)_bubble/.test(html)) return { skip: "DLC·사운드트랙", ai };
  const tags = [...html.matchAll(/class="app_tag"[^>]*>([^<]*)</g)].map((m) => clean(m[1]));
  const mature = clean(html.match(/Mature Content Description<\/h2>[\s\S]*?<i>([\s\S]*?)<\/i>/)?.[1]);
  const adult = [...tags, mature].join("\n").match(ADULT)?.[0];
  if (adult) return { skip: `성인물(${adult})`, ai };
  const devs = html.match(/id="developers_list">([\s\S]*?)<\/div>/)?.[1] || "";
  const org = [...devs.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].slice(0, 2).map((m) => clean(m[1])).join(", ");
  return { org, ai };
}

/* 두 보드가 같은 앱을 한 번만 받는다. */
const steamApps = new Map();

async function steam(today, query) {
  const items = [];
  const seen = new Set();
  for (let start = 0; start < 300 && items.length < NEW_TOP; start += 100) {
    const j = await steamGet(`${STEAM}/search/results/?query&start=${start}&count=100&${STEAM_LIST}${query}&infinite=1&ignore_preferences=1`, "json");
    const rows = [...String(j.results_html).matchAll(/data-ds-appid="(\d+)"[\s\S]*?<img src="([^"]+)"[\s\S]*?class="title">([^<]*)</g)]
      .map(([, appid, image, title]) => ({ appid: Number(appid), image, name: xmlText(title) }))
      .filter((x) => !seen.has(x.appid) && seen.add(x.appid) && !/\b(demo|soundtrack)\b|체험판|데모|사운드트랙/i.test(x.name));
    if (!rows.length) break;
    for (let i = 0; i < rows.length && items.length < NEW_TOP; i += 6) {
      const batch = rows.slice(i, i + 6);
      const apps = await Promise.all(batch.map((x) => {
        if (!steamApps.has(x.appid)) steamApps.set(x.appid, steamApp(x.appid));
        return steamApps.get(x.appid);
      }));
      apps.forEach((app, k) => {
        const { appid, image, name } = batch[k];
        if (items.length >= NEW_TOP) return;
        if (app.skip) console.log(`[rankings] 스팀 제외: ${name} — ${app.skip}`);
        else if (app.org) items.push({ name, org: app.org, url: `${STEAM}/app/${appid}/`, image, appid });
      });
    }
  }
  return { asOf: today, items, valid: (s) => s === undefined };
}

const steamBoard = (label, what, query) => ({
  label, source: "Steam", sourceUrl: `${STEAM}/search/?${STEAM_LIST}${query}`,
  basis: `스팀 한국 상점 인기 판매 순서에서 AI 사용을 공개한 ${what}만 추린 순위`, unit: "",
  min: 5, collect: (today) => steam(today, query),
});

/* 새 보드: rankings.json 에 없으면 수집에 성공했을 때만 넣는다. */
const NEW_BOARDS = {
  game: {
    label: "AI 게임", source: "itch.io", sourceUrl: "https://itch.io/games/tag-ai-generated",
    basis: "itch.io 「AI Assisted」 태그(제작에 AI 사용) 게임의 인기순", unit: "",
    collect: itch,
  },
  cookiemusic: {
    label: "쿠키뮤직", source: "쿠키뮤직(운영사 서비스)", sourceUrl: "https://cookieplay.app/music/charts",
    basis: "쿠키뮤직 일간 차트 순위(표시 수치는 재생수)", unit: "회",
    collect: cookiemusic,
  },
  steamindie: steamBoard("스팀 인디", "인디게임", "&tags=492"),
  steamall: steamBoard("스팀 전체", "게임", ""),
};

const data = JSON.parse(readFileSync(FILE, "utf8"));
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
let changed = false;

const added = Object.entries(NEW_BOARDS)
  .filter(([key]) => !data.boards.some((b) => b.key === key))
  .map(([key, { collect, min, ...meta }]) => ({ key, ...meta, asOf: "", items: [] }));

for (const board of [...data.boards, ...added]) {
  try {
    const extra = NEW_BOARDS[board.key];
    if (board.key !== "opensource" && !ARENA[board.key] && !extra) continue;
    const next = extra ? await extra.collect(today)
      : board.key === "opensource" ? await github(today) : await arena(ARENA[board.key]);

    if (next.items.length < (extra?.min || TOP)) throw new Error(`항목 ${next.items.length}개`);
    if (!next.items.every((it) => it.name && it.org && next.valid(it.score))) throw new Error("이름·회사·점수가 비정상");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.asOf) || next.asOf < board.asOf) throw new Error(`기준일이 이상함: ${next.asOf}`);

    const old = new Map(board.items.map((it) => [it.name, it]));
    const items = next.items.map((it, i) => {
      const prev = old.get(it.name);
      if (!prev) return { rank: i + 1, ...it };
      /* 새 보드는 제작자·주소도 원본을 따른다. */
      return { ...prev, ...(extra ? it : {}), rank: i + 1, score: it.score };
    });

    const sameItems = JSON.stringify(items) === JSON.stringify(board.items);
    /* GitHub 의 기준일은 수집일이라, 값이 그대로면 날짜만 올리지 않는다. */
    if (sameItems && (board.key === "opensource" || board.key === "game" || board.source === "Steam" || next.asOf === board.asOf)) {
      console.log(`[rankings] ${board.key}: 변화 없음`);
      continue;
    }
    board.items = items;
    board.asOf = next.asOf;
    if (added.includes(board)) data.boards.push(board);
    changed = true;
    console.log(`[rankings] ${board.key}: 갱신 (1위 ${items[0].name}, 기준일 ${next.asOf})`);
  } catch (e) {
    console.warn(`::warning::[rankings] ${board.key}: 기존 값 유지 — ${e.message}`);
  }
}

if (changed) {
  data.updatedAt = today;
  writeFileSync(FILE, JSON.stringify(data, null, 2) + "\n");
}

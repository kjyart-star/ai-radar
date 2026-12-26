/* AI 레이더 — AI 순위 보드 수집기 (의존성 없음, Node 20+ 내장 fetch)
 *
 * data/rankings.json 의 보드 4개를 갱신한다.
 *   chat·image·video : LMArena 공개 데이터셋(CC BY 4.0)의 latest 분할, category = overall
 *                      (Hugging Face datasets-server JSON, 키 불필요)
 *   opensource       : GitHub 검색 API — AI 토픽 저장소를 합쳐 스타 순 (GITHUB_TOKEN 은 있으면 사용)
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

/* 보드 key → 데이터셋 config. 대화는 스타일 컨트롤 적용본이다. */
const ARENA = { chat: "text_style_control", image: "text_to_image", video: "text_to_video" };
const TOPICS = ["ai", "llm", "ai-agents"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, headers = {}) {
  const delays = [3000, 10000, 30000];
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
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
    const j = await getJson(`${base}&offset=${page * 100}`);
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
    const j = await getJson(`https://api.github.com/search/repositories?q=topic:${t}&sort=stars&order=desc&per_page=20`, headers);
    if (j.incomplete_results || (j.items || []).length < TOP) throw new Error(`topic:${t} 검색 결과가 불완전함`);
    for (const r of j.items) repos.set(r.full_name, r);
  }
  const items = [...repos.values()]
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, TOP)
    .map((r) => ({ name: r.full_name, org: r.owner?.login, score: r.stargazers_count, url: r.html_url }));
  return { asOf: today, items, valid: (s) => Number.isInteger(s) && s > 0 };
}

const data = JSON.parse(readFileSync(FILE, "utf8"));
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
let changed = false;

for (const board of data.boards) {
  try {
    if (board.key !== "opensource" && !ARENA[board.key]) continue;
    const next = board.key === "opensource" ? await github(today) : await arena(ARENA[board.key]);

    if (next.items.length < TOP) throw new Error(`항목 ${next.items.length}개`);
    if (!next.items.every((it) => it.name && it.org && next.valid(it.score))) throw new Error("이름·회사·점수가 비정상");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.asOf) || next.asOf < board.asOf) throw new Error(`기준일이 이상함: ${next.asOf}`);

    const old = new Map(board.items.map((it) => [it.name, it]));
    const items = next.items.map((it, i) => {
      const prev = old.get(it.name);
      return prev ? { ...prev, rank: i + 1, score: it.score } : { rank: i + 1, ...it };
    });

    const sameItems = JSON.stringify(items) === JSON.stringify(board.items);
    /* GitHub 의 기준일은 수집일이라, 값이 그대로면 날짜만 올리지 않는다. */
    if (sameItems && (board.key === "opensource" || next.asOf === board.asOf)) {
      console.log(`[rankings] ${board.key}: 변화 없음`);
      continue;
    }
    board.items = items;
    board.asOf = next.asOf;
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

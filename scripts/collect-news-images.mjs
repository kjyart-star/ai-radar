/* AI 레이더 — 뉴스리포트 기사 썸네일 수집 (의존성 없음, Node 20+)
 *
 * 관리시스템 브리핑(라이브 action=pub, data/pub.json)과 data/news.json 의 기사 링크에 대해
 * 원문 주소·대표 이미지 주소·매체 이름을 data/news-images.json 에 담는다. 본문은 저장하지 않는다.
 * 원문 해석·og:image 확인은 collect-feeds.mjs / collect-game-news.mjs 와 같은 방식이다
 * (그 파일들은 불러오면 전체 수집이 돌아서 필요한 함수만 옮겨 왔다).
 *
 * items[키] = { u: 원문주소, i: 이미지주소, n: 매체이름, t: 시도횟수(이미지 없을 때만),
 *               x: 매체 기본 이미지로 판정해 버린 주소 }
 * 키: 구글뉴스는 article id 의 뒤 40자, 그 외는 전체 url.
 * 이미 받은 것은 건너뛰므로 여러 번 돌리면 이어진다. 항상 exit 0.
 */
import { writeFileSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import https from "node:https";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "data", "news-images.json");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const PARALLEL = 3, GAP_MS = 400, TIMEOUT = 12000, BUDGET_MS = 8 * 60000, MAX_TRIES = 3, STOP_429 = 5;
const GN_RE = /^https?:\/\/news\.google\.com\/(?:rss\/)?articles\/([A-Za-z0-9_\-]+)/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };

async function fetchRaw(url, { timeout = TIMEOUT, method = "GET", body = null, headers = {} } = {}) {
  const r = await fetch(url, {
    method, body, redirect: "follow", signal: AbortSignal.timeout(timeout),
    headers: { "user-agent": UA, "accept-language": "ko,en;q=0.8", ...headers },
  });
  if (!r.ok) { if (r.body) await r.body.cancel(); throw new Error("HTTP " + r.status); }
  return { ct: r.headers.get("content-type") || "", buf: Buffer.from(await r.arrayBuffer()) };
}
const fetchText = async (url, opts) => (await fetchRaw(url, opts)).buf.toString("utf8");

function entities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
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
  const arr = w ? JSON.parse(JSON.parse(w[1])) : [];
  if (arr[0] !== "garturlres" || !/^https?:\/\//.test(arr[1])) throw new Error("원문 주소 없음");
  return arr[1];
}

/* 일부 언론사는 인증서 체인이 불완전해 fetch 가 실패한다. 공개 메타데이터만 읽으므로
   이 경우에 한해 인증서 검증을 끄고 다시 시도한다. */
function lenientGet(url, { timeout = TIMEOUT, method = "GET", hop = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(e); }
    const req = https.request(u, { method, rejectUnauthorized: false, timeout,
      headers: { "user-agent": UA, "accept-language": "ko,en;q=0.8", accept: "text/html,image/*,*/*;q=0.8" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hop < 5) {
        res.resume();
        return resolve(lenientGet(new URL(res.headers.location, u).href, { timeout, method, hop: hop + 1 }));
      }
      if (res.statusCode >= 400) { res.resume(); return reject(new Error("HTTP " + res.statusCode)); }
      const ct = String(res.headers["content-type"] || "");
      if (method === "HEAD") { res.resume(); return resolve({ ct, buf: Buffer.alloc(0) }); }
      const chunks = []; let n = 0;
      res.on("data", (c) => { n += c.length; if (n > 3e6) { req.destroy(); } else chunks.push(c); });
      res.on("close", () => resolve({ ct, buf: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/* 기사 HTML. 국내 언론사 일부는 EUC-KR 이라 문자셋을 보고 푼다(매체 이름이 깨지지 않게) */
async function fetchArticleHtml(url) {
  let r;
  try { r = await fetchRaw(url); }
  catch (e) {
    if (/^HTTP /.test(e.message)) throw e;
    r = await lenientGet(url);
  }
  const cs = (r.ct.match(/charset=["']?([\w-]+)/i) ||
    r.buf.subarray(0, 4096).toString("latin1").match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
  try { return new TextDecoder(cs).decode(r.buf); } catch { return r.buf.toString("utf8"); }
}

function metaContent(html, attr) {
  const m = html.match(new RegExp("<meta[^>]+(?:property|name)=[\"']" + attr + "[\"'][^>]+content=(?:\"([^\"]*)\"|'([^']*)')", "i")) ||
            html.match(new RegExp("<meta[^>]+content=(?:\"([^\"]*)\"|'([^']*)')[^>]+(?:property|name)=[\"']" + attr + "[\"']", "i"));
  return m ? entities(m[1] || m[2] || "").trim() : "";
}
function extractOgImage(html, base) {
  let img = metaContent(html, "og:image(?::url)?") || metaContent(html, "twitter:image(?::src)?");
  if (!img) return "";
  try { img = new URL(img, base).href; } catch { return ""; }
  img = img.replace(/^http:\/\//i, "https://");
  if (!img.startsWith("https://") || /logo|no[-_]?image|default/i.test(img)) return "";
  return img;
}

/* 이미지 주소가 실제로 이미지를 주는지 확인. HEAD 를 404 로 주는 CDN 이 있어 GET 헤더도 본다.
   webp 를 octet-stream 으로 내리는 곳은 확장자로 인정한다. */
async function imageReachable(url) {
  const ok = (ct) => /^image\//i.test(ct) || /octet-stream/i.test(ct) && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(url);
  for (const method of ["HEAD", "GET"]) {
    try {
      const r = await fetch(url, { method, redirect: "follow", headers: { "user-agent": UA }, signal: AbortSignal.timeout(10000) });
      if (r.body) await r.body.cancel();
      if (r.ok && ok(r.headers.get("content-type") || "")) return true;
    } catch { /* 다음 방법 */ }
  }
  try { return ok((await lenientGet(url, { method: "HEAD", timeout: 10000 })).ct); } catch { return false; }
}

/* ---------- 대상 모으기 ---------- */
function keyOf(url) {
  const m = url.match(GN_RE);
  return m ? m[1].slice(-40) : url;
}

async function livePub() {
  try {
    const html = readFileSync(join(ROOT, "index.html"), "utf8");
    const api = (html.match(/var\s+API\s*=\s*"([^"]*)"/) || [])[1];
    if (!api) return null;
    const j = JSON.parse(await fetchText(api + (api.includes("?") ? "&" : "?") + "action=pub", { timeout: 90000 }));
    return j && Array.isArray(j.reports) ? j : null;
  } catch (e) { console.log("  ! 라이브 pub 실패(무시): " + e.message); return null; }
}

async function collectTargets() {
  const live = await livePub();
  const local = readJson(join(ROOT, "data", "pub.json"));
  const news = readJson(join(ROOT, "data", "news.json"));
  const found = [];
  for (const rep of [...(live?.reports || []), ...(local?.reports || [])]) {
    const date = String(rep.report_date || "").slice(0, 10);
    for (const url of String(rep.content || "").match(/https?:\/\/news\.google\.com\/(?:rss\/)?articles\/[^\s)）<>"']+/g) || []) {
      found.push({ date, url });
    }
  }
  for (const it of news?.items || []) {
    if (/^https?:\/\//.test(it.url || "")) found.push({ date: String(it.date || "").slice(0, 10), url: it.url });
  }
  found.sort((a, b) => b.date.localeCompare(a.date));

  const targets = new Map();
  for (const x of found) {
    const key = keyOf(x.url), prev = targets.get(key);
    if (!prev) targets.set(key, x);
    else if ((prev.url.match(GN_RE) || [])[1] !== (x.url.match(GN_RE) || [])[1]) console.log("  ! 키 충돌: " + key);
  }
  /* 자료 하나라도 못 읽었으면 목록이 모자랄 수 있어 지우지 않는다 */
  return { targets, complete: !!(live && local && news) };
}

/* 같은 이미지가 서로 다른 기사 3건 이상에서 나오면 매체 기본 이미지로 본다 */
function dropDefaultImages(items) {
  const uses = new Map();
  for (const v of Object.values(items)) {
    const img = v.i || v.x;
    if (img) uses.set(img, (uses.get(img) || new Set()).add(v.u));
  }
  for (const v of Object.values(items)) {
    if (v.i && uses.get(v.i).size >= 3) { v.x = v.i; v.i = ""; v.t = MAX_TRIES; }
  }
}

async function main() {
  const start = Date.now();
  const before = readJson(OUT)?.items || {};
  const { targets, complete } = await collectTargets();
  if (!targets.size) return console.log("  대상 0건 — 기존 파일 유지");

  const items = {};
  for (const [k, v] of Object.entries(before)) if (targets.has(k) || !complete) items[k] = { ...v };

  const save = () => {
    dropDefaultImages(items);
    const sorted = Object.fromEntries(Object.keys(items).sort().map((k) => [k, items[k]]));
    const have = [...targets.keys()].filter((k) => items[k]?.i).length;
    console.log(`  대상 ${targets.size}건 · 원문 ${[...targets.keys()].filter((k) => items[k]?.u).length} · 이미지 ${have}`);
    const old = Object.fromEntries(Object.keys(before).sort().map((k) => [k, before[k]]));
    if (JSON.stringify(sorted) === JSON.stringify(old)) return console.log("  변화 없음 — 다시 쓰지 않음");
    writeFileSync(OUT + ".tmp", JSON.stringify({ generated: new Date().toISOString(), items: sorted }, null, 1) + "\n");
    renameSync(OUT + ".tmp", OUT);
  };
  /* 응답이 끝없이 늘어지는 서버가 있어도 모은 것은 남긴다 */
  setTimeout(() => { save(); process.exit(0); }, BUDGET_MS + 45000).unref();

  const todo = [...targets].filter(([k]) => {
    const v = items[k];
    return !v || !(v.u && v.i) && (v.t || 0) < MAX_TRIES;
  });
  console.log(`  이번에 볼 것 ${todo.length}건`);

  let next = 0, limited = 0, done = 0;
  const reasons = {};
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < todo.length && limited < STOP_429 && Date.now() - start < BUDGET_MS) {
      const [key, { url }] = todo[next++];
      const prev = items[key] || {};
      let u = prev.u || "", n = prev.n || "", img = "", why = "";
      try {
        if (!u) {
          u = GN_RE.test(url) ? await resolveGoogleNewsUrl(url) : url;
          limited = 0;
        }
        if (!n) n = new URL(u).hostname.replace(/^www\./, "");
        const html = await fetchArticleHtml(u);
        const site = metaContent(html, "og:site_name").replace(/\s+/g, " ");
        if (site && site.length <= 30 && !site.includes("\uFFFD")) n = site;
        const og = extractOgImage(html, u);
        if (!og) why = "og:image 없음·로고";
        else if (await imageReachable(og)) img = og;
        else why = "이미지 응답 없음";
      } catch (e) {
        /* 구글의 요청 제한은 기사 탓이 아니므로 시도 횟수에 넣지 않는다 */
        if (!u && e.message === "HTTP 429") { limited++; await sleep(5000); continue; }
        why = (u ? "원문: " : "해석: ") + e.message;
      }
      if (why) reasons[why] = (reasons[why] || 0) + 1;
      if (u) items[key] = img ? { u, i: img, n } : { u, i: "", n, t: (prev.t || 0) + 1 };
      else items[key] = { t: (prev.t || 0) + 1 };
      done++;
      await sleep(GAP_MS);
    }
  }));

  if (limited >= STOP_429) console.log("  ! 429 가 이어져 멈춤");
  console.log(`  처리 ${done}건 · 남음 ${todo.length - done}건 · 실패 사유 ${JSON.stringify(reasons)}`);
  save();
}

main().catch((e) => console.log("  ! 썸네일 수집 실패: " + (e.stack || e.message))).finally(() => process.exit(0));

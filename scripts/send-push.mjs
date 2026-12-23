/* AI 레이더 — 웹 푸시 발송 (매일 collect.yml 에서 실행)
   ① 담아 둔 것(saves) 마감 3일 전·1일 전  ② 내 구독(subs) 갱신일·마감일 1일 전
   - FIREBASE_SERVICE_ACCOUNT(JSON 문자열)가 없으면 건너뛰고 exit 0
   - --dry-run : 보내지 않고 대상 수만 출력
   - 로그에는 개수만 남긴다(uid·토큰·제목 금지) */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ORIGIN = "https://ai-radar.kr/";
const MAX_PER_USER = 3;
const DRY = process.argv.includes("--dry-run");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw || !raw.trim()) {
  console.log("[send-push] FIREBASE_SERVICE_ACCOUNT 없음 — 건너뜀");
  process.exit(0);
}

/* ---------- 날짜 (KST) ---------- */
const DAY = 86400000;
function ymd(d) { return d.toISOString().slice(0, 10); }
const kstNow = new Date(Date.now() + 9 * 3600000);
const today = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate()));
const todayStr = ymd(today);
const T1 = new Date(today.getTime() + DAY), T3 = new Date(today.getTime() + 3 * DAY);
const D1 = ymd(T1), D3 = ymd(T3);
const dim = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();

/* 내 구독 항목 { k,id,name,amount,currency,cycle:"m"|"y",dateType:""|"renew"|"end",day,month,date }
   이 날(T)에 갱신·마감인가. index.html 의 subNext 와 같은 규칙(29일 이상은 말일로 본다). */
function subHits(s, T) {
  if (!s || typeof s !== "object") return null;
  if (s.dateType === "end") return /^\d{4}-\d{2}-\d{2}$/.test(String(s.date || "")) && s.date === ymd(T) ? "end" : null;
  if (s.dateType !== "renew") return null;
  const day = Math.floor(Number(s.day) || 0);
  if (day < 1 || day > 31) return null;
  const td = T.getUTCDate(), last = dim(T);
  if (s.cycle === "y") {
    const mo = Math.floor(Number(s.month) || 0);
    if (mo < 1 || mo > 12) return null;
    return mo === T.getUTCMonth() + 1 && Math.min(day, last) === td ? "renew" : null;
  }
  return (day >= 29 ? td === last : td === day) ? "renew" : null;
}

/* ---------- 도구 이름·요금 (data/tools.json) ---------- */
let toolsById = {};
try {
  const tj = JSON.parse(readFileSync(join(ROOT, "data", "tools.json"), "utf8"));
  for (const t of tj.tools || []) if (t && t.id) toolsById[t.id] = t;
} catch { /* 없어도 이름은 s.name 으로 */ }

function subLabel(s) {
  const t = s.id ? toolsById[s.id] : null;
  const name = String((t && t.name) || s.name || s.id || "구독").slice(0, 40);
  let amt = typeof s.amount === "number" && s.amount >= 0 ? s.amount
    : t && typeof t.priceMonthly === "number" && t.priceMonthly >= 0 ? t.priceMonthly : 0;
  const cur = s.currency === "USD" || s.currency === "KRW" ? s.currency
    : t && (t.priceCurrency === "USD" || t.priceCurrency === "KRW") ? t.priceCurrency : "KRW";
  const price = amt > 0 ? (cur === "USD" ? "$" : "₩") + amt.toLocaleString("en-US") : "";
  return { name, price };
}
const KIND = { contest: "공모전", festival: "영화제", gov: "지원사업" };

/* ---------- 메인 ---------- */
const { initializeApp, cert } = await import("firebase-admin/app");
const { getFirestore } = await import("firebase-admin/firestore");
const { getMessaging } = await import("firebase-admin/messaging");

let cred;
try { cred = JSON.parse(raw); } catch { console.log("[send-push] 서비스 계정 JSON 해석 실패 — 건너뜀"); process.exit(0); }
initializeApp({ credential: cert(cred) });
const db = getFirestore(), fcm = getMessaging();

const logId = (uid, key, kind) => createHash("sha1").update([uid, key, kind, todayStr].join("|")).digest("hex");
const BAD = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token", "messaging/invalid-argument"]);

const stat = { users: 0, targets: 0, sent: 0, failed: 0, removed: 0, skipped: 0 };

/* 토큰을 사용자별로 */
const tokSnap = await db.collectionGroup("tokens").get();
const byUser = new Map();
for (const d of tokSnap.docs) {
  const par = d.ref.parent.parent;
  if (!par || par.parent.id !== "pushTokens") continue;
  const x = d.data();
  if (!x.token) continue;
  const list = byUser.get(par.id) || [];
  list.push({ ref: d.ref, token: x.token, prefs: x.prefs || {} });
  byUser.set(par.id, list);
}

for (const [uid, toks] of byUser) {
  stat.users++;
  try {
    const wantDl = toks.filter((t) => t.prefs.deadline !== false);
    const wantSub = toks.filter((t) => t.prefs.subs !== false);
    const cand = []; // {key, kind, title, body, url, tokens}

    if (wantDl.length) {
      const sv = await db.collection("saves").doc(uid).collection("items").get();
      for (const d of sv.docs) {
        const x = d.data(), dl = String(x.deadline || "").slice(0, 10);
        const n = dl === D3 ? 3 : dl === D1 ? 1 : 0;
        if (!n) continue;
        const nm = String(x.title || "담아 둔 항목").slice(0, 60);
        cand.push({
          key: d.id, kind: "d" + n, tokens: wantDl, url: ORIGIN + "#plan",
          title: (n === 1 ? "내일 마감 · " : "마감 3일 전 · ") + nm,
          body: (KIND[x.kind] || "담아 둔 항목") + " 마감이 " + (n === 1 ? "내일" : "3일 뒤") + "예요. 지원할 준비는 되셨나요?",
        });
      }
    }
    if (wantSub.length) {
      const sd = await db.collection("subs").doc(uid).get();
      const items = sd.exists && Array.isArray(sd.data().items) ? sd.data().items : [];
      for (const s of items) {
        const hit = subHits(s, T1);
        if (!hit) continue;
        const { name, price } = subLabel(s);
        cand.push({
          key: "sub:" + String(s.k || s.id || name).slice(0, 50), kind: "sub1", tokens: wantSub, url: ORIGIN + "#subs",
          title: (hit === "end" ? "내일 구독 종료 · " : "내일 결제 · ") + name + (hit === "end" || !price ? "" : " " + price),
          body: hit === "end" ? "구독 마감일이 내일이에요. 연장할지 확인해 보세요." : "구독 갱신일이 내일이에요. 결제 전에 한 번 확인해 보세요.",
        });
      }
    }

    /* 오늘 이미 보낸 것 제외 */
    const refs = cand.map((c) => db.collection("pushLog").doc(logId(uid, c.key, c.kind)));
    const seen = refs.length ? await db.getAll(...refs) : [];
    const fresh = cand.map((c, i) => ({ c, ref: refs[i] })).filter((_, i) => !seen[i].exists);
    stat.skipped += cand.length - fresh.length;
    if (!fresh.length) continue;
    stat.targets += fresh.length;

    /* 최대 3건: 넘으면 앞 2건 + 「외 N건」 */
    let msgs;
    if (fresh.length <= MAX_PER_USER) msgs = fresh.map((f) => f.c);
    else {
      const rest = fresh.length - (MAX_PER_USER - 1);
      msgs = fresh.slice(0, MAX_PER_USER - 1).map((f) => f.c);
      msgs.push({
        tokens: [...new Set(fresh.slice(MAX_PER_USER - 1).flatMap((f) => f.c.tokens))],
        url: ORIGIN + "#plan", title: "외 " + rest + "건의 알림이 더 있어요",
        body: "마감이 다가오는 항목이 더 있어요. 내 계획과 내 구독에서 확인해 보세요.",
      });
    }
    if (DRY) continue;

    let ok = 0;
    for (const m of msgs) {
      const dead = [];
      const res = await fcm.sendEachForMulticast({
        tokens: m.tokens.map((t) => t.token),
        data: { title: m.title, body: m.body, url: m.url, tag: "ar-" + todayStr },
        webpush: { headers: { Urgency: "high", TTL: "43200" } },
      });
      res.responses.forEach((r, i) => {
        if (r.success) { ok++; stat.sent++; return; }
        stat.failed++;
        if (BAD.has(r.error && r.error.code)) dead.push(m.tokens[i].ref);
      });
      for (const ref of dead) { try { await ref.delete(); stat.removed++; } catch { /* 다음 날 재시도 */ } }
    }
    /* 한 건이라도 나갔으면 묶인 것까지 기록(같은 날 재실행 시 중복 방지) */
    if (ok > 0) {
      const batch = db.batch();
      for (const f of fresh) batch.set(f.ref, { uid, key: f.c.key, kind: f.c.kind, date: todayStr });
      await batch.commit();
    }
  } catch (e) {
    stat.failed++;
    console.log("[send-push] 사용자 처리 오류:", e && e.code ? e.code : "unknown");
  }
}

console.log("[send-push]" + (DRY ? " (dry-run)" : "") + " 사용자 " + stat.users + " · 대상 " + stat.targets +
  " · 발송 " + stat.sent + " · 실패 " + stat.failed + " · 무효토큰삭제 " + stat.removed + " · 중복건너뜀 " + stat.skipped);

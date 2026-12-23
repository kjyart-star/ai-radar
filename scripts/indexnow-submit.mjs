#!/usr/bin/env node
// IndexNow 제출 (Bing·Naver·Yandex 등 참여 검색엔진에 바뀐 주소를 알린다. 구글은 미지원)
//
//   사용법
//     node scripts/indexnow-submit.mjs --init     키 파일(<키>.txt)을 저장소 루트에 만든다(처음 한 번)
//     node scripts/indexnow-submit.mjs --dry      제출 대상만 출력(전송 안 함)
//     node scripts/indexnow-submit.mjs            sitemap.xml 의 주소를 전송
//
//   키는 비밀이 아니다. 공식 문서상 사이트 루트에 <키>.txt(내용=키)를 공개로 두는 방식이라
//   저장소에 커밋해도 된다. 키는 8~128자의 영문·숫자·하이픈.
//   이 스크립트는 자동 실행에 넣지 않았다 — 대표가 확인 후 워크플로에 추가한다.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "ai-radar.kr";
const ORIGIN = `https://${HOST}`;
const arg = process.argv[2];

const keyFiles = () => readdirSync(ROOT).filter((f) => /^[A-Za-z0-9-]{8,128}\.txt$/.test(f) && readFileSync(join(ROOT, f), "utf8").trim() === f.slice(0, -4));

if (arg === "--init") {
  if (keyFiles().length) {
    console.log("이미 키 파일이 있습니다:", keyFiles()[0]);
    process.exit(0);
  }
  const key = randomBytes(16).toString("hex");
  writeFileSync(join(ROOT, `${key}.txt`), key + "\n");
  console.log(`키 파일 생성: ${key}.txt (커밋해서 배포하세요)`);
  process.exit(0);
}

const kf = keyFiles()[0];
if (!kf) {
  console.error("키 파일이 없습니다. 먼저 --init 을 실행하세요.");
  process.exit(1);
}
const key = kf.slice(0, -4);
const xml = readFileSync(join(ROOT, "sitemap.xml"), "utf8");
const urlList = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((u) => u.startsWith(ORIGIN));

if (arg === "--dry") {
  console.log(`제출 대상 ${urlList.length}개, 키 파일 ${ORIGIN}/${kf}`);
  process.exit(0);
}
// 한 번에 최대 10,000개까지 보낼 수 있다
const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({ host: HOST, key, keyLocation: `${ORIGIN}/${kf}`, urlList: urlList.slice(0, 10000) }),
});
console.log("IndexNow 응답", res.status, urlList.length, "개 제출");

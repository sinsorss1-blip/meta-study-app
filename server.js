'use strict';
/* META 시험공부 — 학습 기록 + 카카오 알림톡 발송 서버 */
process.env.TZ = process.env.TZ || 'Asia/Seoul'; // "내일", "다음주 목요일"을 한국 날짜로 계산
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');
const { SolapiMessageService } = require('solapi');
const T = require('./public/template.js');
const { classify } = require('./lib/delivery');
const MK = require('./public/makeup.js');
const ICS = require('./lib/ics');
const GC = require('./lib/gcal');

const env = process.env;
const PORT = Number(env.PORT) || 3000;

if (!env.DATABASE_URL) { console.error('DATABASE_URL 환경변수가 없습니다.'); process.exit(1); }

const pool = new Pool({ connectionString: env.DATABASE_URL, ssl: env.PGSSL === '1' ? { rejectUnauthorized: false } : undefined });
const q = (sql, params) => pool.query(sql, params);

/* ---------- 설정 (앱의 '처음 설정' 화면에서 저장, 환경변수가 있으면 그 값이 우선) ---------- */
const S = {}; // settings 테이블 캐시
/* 괄호 안 쉼표('통과(물,생)') 때문에 수업이 둘로 쪼개져 저장된 것 바로잡기 — 서버 시작 때마다(여러 번 돌아도 안전) */
async function repairClasses() {
  const cls = (await q('select id, data from classes')).rows;
  for (const r of cls) { const n = T.normCls(r.data.name); if (n !== r.data.name) await q('update classes set data = jsonb_set(data, \'{name}\', to_jsonb($2::text)) where id=$1', [r.id, n]); r.data.name = n; }
  const byName = new Map(cls.map(r => [r.data.name, r.data]));
  let fixedS = 0, fixedR = 0;
  for (const r of (await q(`select id, data from students where coalesce(data->>'roster','study') = 'study'`)).rows) {
    const names = T.classesOf(r.data);
    const ids = [...new Set([...(r.data.teacherIds || []), ...names.flatMap(n => { const c = byName.get(n) || {}; return [...(c.teacherIds || []), ...(c.assistantIds || [])]; })])];
    if (ids.length !== (r.data.teacherIds || []).length) { await q('update students set data = jsonb_set(data, \'{teacherIds}\', $2::jsonb) where id=$1', [r.id, JSON.stringify(ids)]); fixedS++; }
  }
  const all = [...byName.keys()];
  for (const r of (await q(`select id, data->>'cls' as c from records where coalesce(data->>'cls','') <> ''`)).rows) {
    if (byName.has(r.c)) continue;
    const hit = all.filter(n => n.startsWith(r.c + ',') || n.endsWith(',' + r.c) || n === T.normCls(r.c));
    if (hit.length === 1) { await q('update records set data = jsonb_set(data, \'{cls}\', to_jsonb($2::text)) where id=$1', [r.id, hit[0]]); fixedR++; }
  }
  if (fixedS || fixedR) console.log(`수업 이름 복구: 학생 ${fixedS}명, 기록 ${fixedR}건`);
  /* 따로 쌓였던 자습 기록(보내기 전)은 그날 시험대비 기록의 '자습 태도'로 합침 */
  const selfs = (await q(`select * from records where data->>'mode' = 'self' and not sent`)).rows;
  for (const r of selfs) await q(`update records set data = data || jsonb_build_object('mode','exam','selfNote', coalesce(data->>'cmt',''),'cmt','') where id=$1`, [r.id]);
  if (selfs.length) console.log(`자습 기록 ${selfs.length}건을 시험대비 기록으로 합침`);
}
async function loadSettings() {
  const r = await q('select key, value from settings');
  for (const row of r.rows) S[row.key] = row.value;
  if (!S.sessionSecret) await saveSetting('sessionSecret', crypto.randomBytes(32).toString('hex'));
  if (!S.codePepper) await saveSetting('codePepper', crypto.randomBytes(32).toString('hex'));
  if (!S.calSecret) await saveSetting('calSecret', crypto.randomBytes(32).toString('hex'));
  applyGcal();
  await loadTeachers();
  // 설정 코드를 따로 안 줬으면 서버가 하나 만들어 로그에 남깁니다 (처음 설정 전까지만)
  if (!env.SETUP_TOKEN && !isConfigured()) {
    if (!S.setupToken) await saveSetting('setupToken', crypto.randomBytes(6).toString('hex'));
    console.log(`처음 설정 주소: /?setup=${S.setupToken}`);
  }
  applySolapi();
}
async function saveSetting(key, value) {
  await q('insert into settings(key, value) values($1, $2::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()', [key, JSON.stringify(value)]);
  S[key] = value;
}

const SOL = {};
let ALIM_ON = false;
let sms = null;
function applySolapi() {
  SOL.key = env.SOLAPI_API_KEY || S.solapiKey || '';
  SOL.secret = env.SOLAPI_API_SECRET || S.solapiSecret || '';
  SOL.pfId = env.SOLAPI_PFID || S.solapiPfId || env.DEFAULT_SOLAPI_PFID || '';
  SOL.tpl = env.SOLAPI_TEMPLATE_ID || S.solapiTemplateId || env.DEFAULT_SOLAPI_TEMPLATE_ID || '';
  SOL.from = String(env.SOLAPI_SENDER || S.solapiSender || '').replace(/\D/g, '');
  ALIM_ON = !!(SOL.key && SOL.secret && SOL.pfId && SOL.tpl);
  sms = ALIM_ON ? new SolapiMessageService(SOL.key, SOL.secret) : null;
}

/* 접속 코드: 환경변수 APP_PASSWORD 또는 설정 화면에서 만든 값(해시로 저장) */
const isConfigured = () => !!(env.APP_PASSWORD || S.appPassword);
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') };
}
function checkPassword(pw) {
  pw = String(pw || '');
  if (env.APP_PASSWORD) {
    const a = crypto.createHash('sha256').update(pw).digest(), b = crypto.createHash('sha256').update(env.APP_PASSWORD).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (!S.appPassword) return false;
  const a = crypto.scryptSync(pw, S.appPassword.salt, 32), b = Buffer.from(S.appPassword.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* 강사: 원장이 정해 준 고유 번호로 로그인, 담당 학생만 봄 */
const TEACHERS = new Map(); // id -> {id, name, active, codeKey}
async function loadTeachers() {
  const r = await q('select id, name, title, active, code_key from teachers order by created_at');
  TEACHERS.clear();
  for (const t of r.rows) TEACHERS.set(t.id, { id: t.id, name: t.name, title: t.title || '강사', active: t.active, codeKey: t.code_key });
}
const codeKey = code => crypto.createHmac('sha256', S.codePepper).update(String(code || '').trim()).digest('hex');
function findTeacherByCode(code) {
  const k = codeKey(code);
  for (const t of TEACHERS.values()) if (t.codeKey === k) return t;
  return null;
}
const teacherList = () => [...TEACHERS.values()].map(t => ({ id: t.id, name: t.name, title: t.title, active: t.active }));
const TITLES = ['강사', '조교'];
const display = t => `${t.name} ${t.title}`;
const adminName = () => (S.adminName && S.adminName !== '원장' ? S.adminName : '민지홍 원장');
/* 원장도 수업 담당이 될 수 있음: 담당 id 'admin' */
const ADMIN_ID = 'admin';
const isAdminName = n => { const k = String(n || '').replace(/\s/g, ''); const a = adminName().replace(/\s/g, '');
  return ['원장', '원장님', '민지홍', '민지홍원장', '민지홍원장님', a, a.replace(/원장님?$/, '')].includes(k); };

let SERVER_IP = '';
async function detectServerIp() {
  try {
    const r = await fetch('https://checkip.amazonaws.com', { signal: AbortSignal.timeout(5000) });
    SERVER_IP = (await r.text()).trim();
  } catch (e) { SERVER_IP = ''; }
}

/* ---------- DB ---------- */
async function migrate() {
  await q(`create table if not exists students(
    id text primary key, data jsonb not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
  await q(`create table if not exists records(
    id text primary key, student_id text not null, date text not null,
    sent boolean not null default false, data jsonb not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
  await q('create index if not exists records_student on records(student_id)');
  await q('create index if not exists records_unsent on records(sent) where not sent');
  await q('create index if not exists records_date on records(date)');
  await q('create table if not exists settings(key text primary key, value jsonb not null, updated_at timestamptz not null default now())');
  await q('create table if not exists classes(id text primary key, data jsonb not null)');
  await q(`create table if not exists teachers(
    id text primary key, name text not null, code_key text not null unique,
    active boolean not null default true, created_at timestamptz not null default now())`);
  await q(`alter table teachers add column if not exists title text not null default '강사'`);
  await q(`create table if not exists makeups(
    id text primary key, date text not null, time text not null, data jsonb not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
  await q('create index if not exists makeups_date on makeups(date)');
  await q(`create table if not exists exams(
    id text primary key, date text not null, data jsonb not null,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
}

const newId = () => crypto.randomBytes(10).toString('hex');
const str = (v, max = 2000) => (v === null || v === undefined ? '' : String(v)).slice(0, max).trim();
const num = v => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function cleanStudent(b) {
  const d = {};
  for (const f of ['name', 'school', 'grade', 'cls', 'parent', 'phone', 'kakao']) d[f] = str(b[f], 100);
  d.cls = str(b.cls, 400); // 수업 여러 개(긴 수업명)도 잘리지 않게
  d.memo = str(b.memo, 2000);
  d.status = ['재원', '휴원', '퇴원'].includes(b.status) ? b.status : '재원';
  d.roster = b.roster === 'exam' ? 'exam' : 'study';
  for (const f of ['examName', 'examSubject', 'examRange', 'examBook']) d[f] = str(b[f], 200);
  d.examBooks = Array.isArray(b.examBooks) ? b.examBooks.map(x => str(x, 100)).filter(Boolean).slice(0, 12) : (d.examBook ? [d.examBook] : []);
  d.examDate = DATE_RE.test(b.examDate) ? b.examDate : '';
  d.selfTimes = str(b.selfTimes, 200); // 자습 시간 (시험대비)
  d.selfWalkIn = DATE_RE.test(b.selfWalkIn) ? b.selfWalkIn : ''; // 자습 시간이 아닌데 온 날
  d.selfSkip = DATE_RE.test(b.selfSkip) ? b.selfSkip : ''; // 보강 시간에 수업을 받아 자습 목록에서 뺀 날
  d.teacherIds = Array.isArray(b.teacherIds) ? [...new Set(b.teacherIds.map(String))].filter(id => id === ADMIN_ID || TEACHERS.has(id)) : [];
  return d;
}
function cleanRecord(b) {
  const d = {};
  for (const f of ['att', 'subj', 'unit', 'testName', 'hw', 'mood', 'examName', 'examSubject', 'examBook', 'cls']) d[f] = str(b[f], 200);
  for (const f of ['body', 'next', 'cmt', 'review']) d[f] = str(b[f], 3000);
  d.hwRate = b.hwRate === 'none' ? 'none' : num(b.hwRate); if (typeof d.hwRate === 'number') d.hwRate = Math.max(0, Math.min(100, Math.round(d.hwRate)));
  d.examDate = DATE_RE.test(b.examDate) ? b.examDate : '';
  d.score = num(b.score); d.max = num(b.max);
  d.mode = b.mode === 'exam' ? 'exam' : 'study';
  d.examRange = str(b.examRange, 300); // 시험범위
  d.progress = num(b.progress); if (d.progress !== null) d.progress = Math.max(0, Math.min(100, Math.round(d.progress)));
  const pct = x => { const n = num(x); return n === null ? null : Math.max(0, Math.min(100, Math.round(n))); };
  if (Array.isArray(b.books)) d.books = b.books.slice(0, 12).map(x => ({ name: str(x && x.name, 100), pct: pct(x && x.pct) })).filter(x => x.name || x.pct !== null);
  if (Array.isArray(b.checks)) d.checks = b.checks.filter(c => c && T.SELF[c.s] && Number.isFinite(+c.at)).slice(-30).map(c => ({ at: +c.at, s: c.s, by: str(c.by, 50) }));
  if (b.selfNote !== undefined) d.selfNote = str(b.selfNote, 1000);
  d.date = DATE_RE.test(b.date) ? b.date : null;
  return d;
}
const stuRow = r => ({ id: r.id, ...r.data });
const recRow = r => ({ id: r.id, ...r.data, studentId: r.student_id, date: r.date, sent: r.sent, createdAt: r.created_at && +r.created_at });

async function getStudent(id) { const r = await q('select * from students where id=$1', [id]); return r.rows[0] ? stuRow(r.rows[0]) : null; }
async function getRecord(id) { const r = await q('select * from records where id=$1', [id]); return r.rows[0] ? recRow(r.rows[0]) : null; }
async function patchRecord(id, patch, sent) {
  const r = await q(`update records set data = data || $2::jsonb, sent = coalesce($3, sent), updated_at = now() where id=$1 returning *`,
    [id, JSON.stringify(patch), sent === undefined ? null : sent]);
  return r.rows[0] ? recRow(r.rows[0]) : null;
}

/* ---------- 로그인 ---------- */
const COOKIE = 'meta_s';
const DAYS = 180;
const hmac = v => crypto.createHmac('sha256', env.SESSION_SECRET || S.sessionSecret).update(v).digest('hex');
const makeToken = (role, tid) => { const body = [Date.now() + DAYS * 864e5, role, tid || '-'].join('.'); return body + '.' + hmac(body); };
function validToken(t) {
  if (!t) return null;
  const parts = t.split('.');
  if (parts.length !== 4) return null; // 예전 형식 쿠키는 다시 로그인
  const [exp, role, tid, sig] = parts;
  if (Number(exp) < Date.now()) return null;
  const a = Buffer.from(sig), b = Buffer.from(hmac(`${exp}.${role}.${tid}`));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (role === 'admin') return { role: 'admin', name: adminName() };
  if (role === 'teacher') {
    const te = TEACHERS.get(tid);
    if (!te || !te.active) return null;
    return { role: 'teacher', tid, name: display(te), title: te.title };
  }
  return null;
}
const readCookie = (req, name) => {
  const m = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
};
const tries = new Map();
const globalFails = []; // 짧은 번호를 여러 곳에서 맞혀 보는 것을 막기 위한 전체 실패 기록

/* ---------- 알림톡 발송 ---------- */
function phoneOf(stu) { return (stu && stu.phone || '').replace(/\D/g, ''); }

/* 기록 종류에 맞는 알림톡 템플릿: 시험대비 → exam_v1(등록됐으면), 학습 → study_v2(등록됐으면), 아니면 처음 승인된 study_v1 */
function tplFor(mode) {
  if (mode === 'self') return { key: 'self_v1', id: S.tplSelfId || null };
  if (mode === 'exam' && S.tplExamId) return { key: 'exam_v1', id: S.tplExamId };
  if (S.tplStudyV2Id) return { key: 'study_v2', id: S.tplStudyV2Id };
  return { key: 'study_v1', id: SOL.tpl };
}
/* 메시지의 '담당 선생님' = 학생에게 지정된 강사(조교 제외). 시험대비 명단에 강사가 없으면 같은 학생의 수업 명단 강사, 그래도 없으면 원장
   여러 과목을 듣는 학생은 기록을 쓴 사람이 그 학생의 담당 강사면 그 강사 한 명만 */
const classesOf = T.classesOf;
function leadFrom(stu, studyTwin, writerId) {
  const pick = s => ((s && s.teacherIds) || []).map(id => id === ADMIN_ID ? { name: adminName(), title: '원장' } : TEACHERS.get(id)).filter(t => t && t.title !== '조교').map(t => t.name);
  const w = writerId && TEACHERS.get(writerId);
  if (w && w.title !== '조교' && [stu, studyTwin].some(x => x && (x.teacherIds || []).includes(writerId))) return w.name;
  let n = pick(stu);
  if (!n.length && studyTwin) n = pick(studyTwin);
  return n.length ? n.join(', ') : adminName();
}
/* 반 기록이면 그 수업 담당 강사(원장 포함, 조교 제외)가 '담당 선생님' */
async function leadForRec(stu, writerId, cls) {
  if (cls) {
    const r = await q(`select data from classes where data->>'name' = $1`, [cls]);
    const c = r.rows[0] && r.rows[0].data;
    const n = ((c && c.teacherIds) || []).map(id => id === ADMIN_ID ? adminName() : (TEACHERS.get(id) || {}).name).filter(Boolean);
    if (n.length) return n.join(', ');
  }
  return leadOf(stu, writerId);
}
async function leadOf(stu, writerId) {
  if (!stu) return adminName();
  let twin = null;
  if (stu.roster === 'exam') {
    const r = await q(`select data from students where coalesce(data->>'roster','study') = 'study' and data->>'name' = $1 and coalesce(data->>'school','') = $2 limit 1`, [stu.name || '', stu.school || '']);
    twin = r.rows[0] && r.rows[0].data;
  }
  return leadFrom(stu, twin, writerId);
}
async function sendAlimtalk(rec, stu) {
  const to = phoneOf(stu);
  if (!/^01\d{8,9}$/.test(to)) throw new Error('학부모 휴대폰 번호가 없거나 올바르지 않습니다.');
  const tp = tplFor(rec.mode);
  if (!tp.id) throw new Error('자습 안내 알림톡 템플릿이 아직 등록되지 않았습니다. 승인 후 알림톡 설정 ④에 템플릿 ID를 넣어 주세요.');
  const v = T.fit(T.vars(rec, stu, tp.key), tp.key);
  const variables = {};
  for (const [k, val] of Object.entries(v)) variables['#{' + k + '}'] = val;
  const msg = { to, kakaoOptions: { pfId: SOL.pfId, templateId: tp.id, variables, disableSms: !SOL.from } };
  if (SOL.from) msg.from = SOL.from;
  let res;
  try { res = await sms.send(msg); }
  catch (e) {
    const f = e && e.failedMessageList && e.failedMessageList[0];
    if (f) throw new Error(`${f.statusMessage} (${f.statusCode})`);
    const m = String(e && e.message || '');
    if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND/i.test(m)) throw new Error('솔라피 서버에 연결하지 못했습니다. 잠시 후 다시 보내 주세요.');
    throw new Error(m || '발송에 실패했습니다.');
  }
  const failed = (res && res.failedMessageList) || [];
  if (failed.length) throw new Error(`${failed[0].statusMessage} (${failed[0].statusCode})`);
  return { groupId: res && res.groupInfo && res.groupInfo.groupId || null, to };
}

async function appendLog(id, entry) {
  await q(`update records set data = jsonb_set(data, '{sendLog}', coalesce(data->'sendLog', '[]'::jsonb) || $2::jsonb) where id = $1`, [id, JSON.stringify([entry])]);
}
async function sendOne(id, force, user) {
  const by = user ? user.name : '';
  const rec = await getRecord(id);
  if (!rec) return { id, ok: false, error: '기록을 찾을 수 없습니다.' };
  if (rec.sent && rec.sendMethod === 'alimtalk' && !force) return { id, ok: false, error: '이미 알림톡으로 보낸 기록입니다.', already: true };
  const stu0 = await getStudent(rec.studentId);
  const stu = stu0 && { ...stu0, lead: rec.lead || await leadOf(stu0, rec.createdBy) };
  try {
    const r = await sendAlimtalk(rec, stu);
    const at = Date.now(), text = T.message(rec, stu, tplFor(rec.mode).key);
    await appendLog(id, { at, by, method: 'alimtalk', ok: true, to: r.to });
    const out = await patchRecord(id, { sentAt: at, sentBy: by, sentText: text, sendMethod: 'alimtalk', sendStatus: 'ok', sendError: null, groupId: r.groupId, sentTo: r.to, delivery: { state: 'pending' } }, true);
    setTimeout(() => checkDelivery(out).catch(() => {}), 20e3);
    return { id, ok: true, record: out };
  } catch (e) {
    await appendLog(id, { at: Date.now(), by, method: 'alimtalk', ok: false, error: String(e.message).slice(0, 200) });
    const out = await patchRecord(id, { sendStatus: 'failed', sendError: String(e.message).slice(0, 300), failedAt: Date.now(), sentBy: by });
    return { id, ok: false, error: e.message, record: out };
  }
}

/* ---------- 도착 결과 확인 ---------- */
// 카톡 도착 / 문자로 대체 도착 / 실패를 솔라피에 물어 기록에 남깁니다.
async function checkDelivery(rec) {
  if (!sms || !rec || !rec.groupId) return rec;
  const res = await sms.getMessages({ groupId: rec.groupId, limit: 20 });
  const msgs = Object.values((res && res.messageList) || {});
  const d = classify(msgs, { fallback: !!SOL.from, ageMs: Date.now() - (rec.sentAt || 0) });
  const delivery = { ...d, checkedAt: Date.now() };
  if (d.state === 'failed') {
    // 카톡도 문자도 못 받았으면 다시 '전송 대기'로 돌려 놓습니다.
    return patchRecord(rec.id, { delivery, sendStatus: 'failed', sendError: '도착 실패: ' + (d.reason || d.code || '사유 미상'), failedAt: Date.now() }, false);
  }
  return patchRecord(rec.id, { delivery });
}

let polling = false;
async function pollDeliveries() {
  if (!ALIM_ON || polling) return;
  polling = true;
  try {
    const r = await q(`select * from records
      where sent and data->>'sendMethod' = 'alimtalk' and data->>'groupId' is not null
        and coalesce(data->'delivery'->>'state', 'pending') in ('pending', 'unknown')
        and (data->>'sentAt')::bigint > $1
      order by (data->>'sentAt')::bigint desc limit 40`, [Date.now() - 3 * 864e5]);
    for (const row of r.rows) {
      try { await checkDelivery(recRow(row)); } catch (e) { console.error('도착 결과 확인 실패:', e.message); }
    }
  } catch (e) { console.error('도착 결과 확인 오류:', e.message); }
  finally { polling = false; }
}

/* ---------- 앱 ---------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); next(); });

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(500).json({ error: '서버 오류가 발생했습니다.' }); });

app.get('/healthz', (req, res) => res.send('ok'));

/* ---------- 보강 일정: 캘린더 구독 주소 (로그인 없이 캘린더 앱이 읽어 감, 주소 자체가 열쇠) ---------- */
const feedSig = uid => crypto.createHmac('sha256', S.calSecret).update('cal:' + uid).digest('hex').slice(0, 32);
const feedToken = uid => `${uid}-${feedSig(uid)}`;
function feedUser(token) {
  const i = String(token || '').lastIndexOf('-'); if (i < 1) return null;
  const uid = token.slice(0, i), a = Buffer.from(token.slice(i + 1)), b = Buffer.from(feedSig(uid));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (uid === ADMIN_ID) return { role: 'admin' };
  const te = TEACHERS.get(uid);
  return te && te.active ? { role: 'teacher', tid: uid } : null;
}
const FEEDS = { 'all.ics': ['', '메타 상담·보강'], 'normal.ics': ['normal', '메타 학습관리 보강'], 'exam.ics': ['exam', '메타 시험대비 보강'], 'consult.ics': ['consult', '메타 상담'] };
app.get('/cal/:token/:file', wrap(async (req, res) => {
  const user = feedUser(req.params.token), f = FEEDS[req.params.file];
  if (!user || !f) return res.status(404).send('Not found');
  const since = MK.ymd(new Date(Date.now() - 90 * 864e5));
  const items = (await makeupsFor(user, since, true)).filter(x => !f[0] || x.kind === f[0] || (f[0] === 'exam' && x.kind === 'final'));
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Cache-Control', 'no-cache');
  res.send(ICS.build(items, f[1]));
}));

app.post('/api/login', (req, res) => {
  const ip = req.ip, now = Date.now();
  const t = tries.get(ip) || { n: 0, until: 0 };
  if (t.until > now) return res.status(429).json({ error: '시도가 너무 많습니다. 15분 뒤에 다시 해 주세요.' });
  while (globalFails.length && globalFails[0] < now - 10 * 60e3) globalFails.shift();
  if (globalFails.length >= 30) return res.status(429).json({ error: '잘못된 시도가 많아 잠시 로그인을 막았습니다. 10분 뒤에 다시 해 주세요.' });
  if (!isConfigured()) return res.status(409).json({ error: '아직 처음 설정이 끝나지 않았습니다.' });
  const pw = req.body && req.body.password;
  let role = null, tid = null;
  if (checkPassword(pw)) role = 'admin';
  else { const te = findTeacherByCode(pw); if (te && te.active) { role = 'teacher'; tid = te.id; } }
  if (!role) {
    t.n += 1; if (t.n >= 5) { t.n = 0; t.until = now + 15 * 60e3; } tries.set(ip, t);
    globalFails.push(now);
    return res.status(401).json({ error: '접속 번호가 맞지 않습니다.' });
  }
  tries.delete(ip);
  setSession(req, res, role, tid);
  res.json({ ok: true, role });
});
function setSession(req, res, role = 'admin', tid = null) {
  const secure = req.secure ? '; Secure' : '';
  res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(makeToken(role, tid))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure}`);
}

/* ---------- 처음 설정 ---------- */
app.get('/api/setup/status', (req, res) => res.json({ configured: isConfigured() }));
app.post('/api/setup', wrap(async (req, res) => {
  if (isConfigured()) return res.status(409).json({ error: '이미 설정이 끝났습니다. 접속 코드로 들어와 주세요.' });
  const b = req.body || {};
  const token = String(b.token || '');
  const want = env.SETUP_TOKEN || S.setupToken || '';
  const ok = want && token.length === want.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(want));
  if (!ok) return res.status(403).json({ error: '설정 코드가 맞지 않습니다. 받은 주소 그대로 열어 주세요.' });
  const pw = String(b.password || '');
  if (pw.length < 6) return res.status(400).json({ error: '접속 코드는 6자 이상으로 정해 주세요.' });
  await saveSolapiFields(b);
  await saveSetting('appPassword', hashPassword(pw));
  setSession(req, res);
  res.json({ ok: true, alimtalk: ALIM_ON });
}));
async function saveSolapiFields(b) {
  const map = { solapiKey: 'key', solapiSecret: 'secret', solapiPfId: 'pfId', solapiTemplateId: 'templateId', solapiSender: 'sender' };
  for (const [k, f] of Object.entries(map)) {
    if (b[f] === undefined) continue;
    const v = str(b[f], 200);
    if (v || f === 'sender') await saveSetting(k, v); // 빈칸이면 기존 값 유지 (발신번호는 비우기 가능)
  }
  applySolapi();
}
app.post('/api/logout', (req, res) => { res.set('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`); res.json({ ok: true }); });

app.use('/api', (req, res, next) => {
  const u = validToken(readCookie(req, COOKIE));
  if (!u) return res.status(401).json({ error: '로그인이 필요합니다.' });
  req.user = u;
  /* 조교: 담당 학생 기록 입력과 자습 관리만 (상담·보강, 전송, 학생 관리, 설정은 못 함) */
  if (u.role !== 'admin' && (TEACHERS.get(u.tid) || {}).title === '조교') {
    const p = req.originalUrl.split('?')[0], m = req.method;
    const deny = /^\/api\/(makeups|exams|exam-period|calendar|sendlog|send-batch|export\.csv|settings|teachers)(\/|$)/.test(p)
      || /^\/api\/records\/[^/]+\/(mark|send|check)$/.test(p)
      || /^\/api\/students(\/|$)/.test(p)
      || (/^\/api\/classes(\/|$)/.test(p) && m !== 'GET')
      || p === '/api/self/times';
    if (deny) return res.status(403).json({ error: '조교 계정은 담당 학생 기록 입력과 자습 관리만 할 수 있습니다.' });
  }
  if (u.role !== 'admin') { // 누가 기록·발송했는지는 원장만 봄
    const json = res.json.bind(res);
    res.json = body => json(hideAuthors(body));
  }
  next();
});
const AUTHOR_KEYS = new Set(['teacher', 'teacherName', 'sentBy', 'createdBy', 'by']);
function hideAuthors(v) {
  if (Array.isArray(v)) return v.map(hideAuthors);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (v.role && v.name !== undefined && Object.keys(v).length <= 6 && !v.studentId) return v; // /api/me 등 본인 정보
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!AUTHOR_KEYS.has(k)) o[k] = hideAuthors(x);
    return o;
  }
  return v;
}
const isAdmin = req => req.user.role === 'admin';
const adminOnly = (req, res, next) => isAdmin(req) ? next() : res.status(403).json({ error: '원장님만 할 수 있는 작업입니다.' });
const canSee = (req, stu) => !!stu && (isAdmin(req) || (stu.teacherIds || []).includes(req.user.tid));
/* 강사·조교가 볼 수 있는 기록: 시험대비 기록(담당 학생), 본인이 쓴 기록, 본인 담당 수업의 반별 기록
   → 같은 학생이라도 원장·다른 강사 수업의 기록은 안 보임 */
async function myClasses(req) {
  if (isAdmin(req)) return null;
  const r = await q(`select data->>'name' as n from classes where data->'teacherIds' ? $1 or data->'assistantIds' ? $1`, [req.user.tid]);
  return new Set(r.rows.map(x => x.n));
}
function recVisible(req, rec, mine) {
  if (isAdmin(req)) return true;
  if (!rec) return false;
  if (rec.mode === 'exam' || rec.mode === 'self') return true;
  if (rec.createdBy && rec.createdBy === req.user.tid) return true;
  return !!(rec.cls && mine && mine.has(rec.cls));
}
async function recordFor(req, id) {
  const rec = await getRecord(id);
  if (!rec) return null;
  if (isAdmin(req)) return rec;
  if (!canSee(req, await getStudent(rec.studentId))) return null;
  return recVisible(req, rec, await myClasses(req)) ? rec : null;
}
app.use(['/api/settings', '/api/teachers', '/api/export.csv'], (req, res, next) => adminOnly(req, res, next));

app.get('/api/me', (req, res) => res.json(req.user));

/* 강사 관리 (원장 전용) */
function checkCode(code, exceptId) {
  code = String(code || '').trim();
  if (!/^\d{4}$/.test(code)) return '강사 고유 번호는 숫자 4자리로 정해 주세요.';
  if (checkPassword(code)) return '원장 접속 코드와 같은 번호는 쓸 수 없습니다.';
  const other = findTeacherByCode(code);
  if (other && other.id !== exceptId) return `이미 ${other.name} 선생님이 쓰는 번호입니다.`;
  return null;
}
app.get('/api/teachers', (req, res) => res.json(teacherList()));
app.post('/api/teachers', wrap(async (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 40); if (!name) return res.status(400).json({ error: '강사 이름을 입력해 주세요.' });
  const err = checkCode(b.code); if (err) return res.status(400).json({ error: err });
  const id = newId();
  const title = TITLES.includes(b.title) ? b.title : '강사';
  await q('insert into teachers(id, name, code_key, title) values($1, $2, $3, $4)', [id, name, codeKey(b.code), title]);
  await loadTeachers(); res.json(teacherList());
}));
app.put('/api/teachers/:id', wrap(async (req, res) => {
  const te = TEACHERS.get(req.params.id); if (!te) return res.status(404).json({ error: '강사를 찾을 수 없습니다.' });
  const b = req.body || {};
  if (b.name !== undefined) { const name = str(b.name, 40); if (!name) return res.status(400).json({ error: '강사 이름을 입력해 주세요.' }); await q('update teachers set name=$2 where id=$1', [te.id, name]); }
  if (b.code) { const err = checkCode(b.code, te.id); if (err) return res.status(400).json({ error: err }); await q('update teachers set code_key=$2 where id=$1', [te.id, codeKey(b.code)]); }
  if (b.active !== undefined) await q('update teachers set active=$2 where id=$1', [te.id, !!b.active]);
  if (TITLES.includes(b.title)) await q('update teachers set title=$2 where id=$1', [te.id, b.title]);
  await loadTeachers(); res.json(teacherList());
}));
app.delete('/api/teachers/:id', wrap(async (req, res) => {
  const id = req.params.id;
  await q('delete from teachers where id=$1', [id]);
  await q(`update students set data = jsonb_set(data, '{teacherIds}', (data->'teacherIds') - $1::text) where data->'teacherIds' ? $1`, [id]);
  await loadTeachers(); res.json(teacherList());
}));

app.get('/api/settings', (req, res) => {
  res.json({
    alimtalk: ALIM_ON, serverIp: SERVER_IP,
    pfId: SOL.pfId, templateId: SOL.tpl, sender: SOL.from,
    keyTail: SOL.key ? SOL.key.slice(-4) : '', hasSecret: !!SOL.secret,
    fromEnv: !!(env.SOLAPI_API_KEY || env.SOLAPI_API_SECRET),
    adminName: adminName(), tplStudyV2Id: S.tplStudyV2Id || '', tplExamId: S.tplExamId || '', tplSelfId: S.tplSelfId || '',
    tpl: { study: tplFor('study').key, exam: tplFor('exam').key, self: 'self_v1' }
  });
});
app.put('/api/settings', wrap(async (req, res) => {
  const b = req.body || {};
  await saveSolapiFields(b);
  if (b.adminName !== undefined) await saveSetting('adminName', str(b.adminName, 30) || '민지홍 원장');
  for (const k of ['tplStudyV2Id', 'tplExamId', 'tplSelfId']) if (b[k] !== undefined) await saveSetting(k, str(b[k], 100));
  if (b.newPassword !== undefined && b.newPassword !== '') {
    if (env.APP_PASSWORD) return res.status(400).json({ error: '접속 코드가 서버 설정 파일에 들어 있어 여기서 바꿀 수 없습니다.' });
    if (String(b.newPassword).length < 6) return res.status(400).json({ error: '접속 코드는 6자 이상으로 정해 주세요.' });
    await saveSetting('appPassword', hashPassword(String(b.newPassword)));
    await saveSetting('sessionSecret', crypto.randomBytes(32).toString('hex')); // 다른 기기는 다시 로그인
    setSession(req, res);
  }
  res.json({ ok: true, alimtalk: ALIM_ON });
}));

app.get('/api/bootstrap', wrap(async (req, res) => {
  const admin = isAdmin(req);
  const s = admin ? await q('select * from students') : await q(`select * from students where data->'teacherIds' ? $1`, [req.user.tid]);
  const ids = s.rows.map(r => r.id);
  const [last, p] = await Promise.all([
    q('select student_id, max(date) as d from records where student_id = any($1) group by student_id', [ids]),
    q('select * from records where not sent and student_id = any($1) order by date desc, created_at desc limit 500', [ids])
  ]);
  const lastMap = Object.fromEntries(last.rows.map(r => [r.student_id, r.d]));
  const mine = await myClasses(req);
  const study = (await q(`select data from students where coalesce(data->>'roster','study') = 'study'`)).rows.map(r => r.data);
  const twinOf = d => d.roster === 'exam' ? study.find(x => x.name === d.name && (x.school || '') === (d.school || '')) : null;
  res.json({
    me: req.user,
    teachers: admin ? teacherList() : [],
    classes: await allClasses(),
    students: s.rows.map(r => ({ ...stuRow(r), lead: leadFrom(r.data, twinOf(r.data)), lastRecordAt: lastMap[r.id] || null })),
    pending: p.rows.map(recRow).filter(x => recVisible(req, x, mine)),
    config: { alimtalk: ALIM_ON, smsFallback: ALIM_ON && !!SOL.from, selfReady: !!S.tplSelfId, tpl: { study: tplFor('study').key, exam: tplFor('exam').key, self: 'self_v1' } }
  });
}));

/* students */
app.post('/api/students', wrap(async (req, res) => {
  const d = cleanStudent(req.body || {}); if (!d.name) return res.status(400).json({ error: '이름을 입력해 주세요.' });
  if (isAdmin(req) && !d.teacherIds.length && d.roster === 'study') d.teacherIds = classTeachers(await allClasses(), classesOf(d)); // 수업명으로 담당 자동
  if (!isAdmin(req)) d.teacherIds = [req.user.tid]; // 강사가 추가한 학생은 본인 담당
  const id = newId(); await q('insert into students(id,data) values($1,$2)', [id, d]); res.json({ id, ...d });
}));
/* ---------- 수업(반) 정보: 요일·시간·수업명·담당 강사 ---------- */
const teacherByName = n => {
  const all = [...TEACHERS.values()], raw = String(n).trim(), cut = x => x.replace(/\s*(선생님|강사|조교|T)$/, '').trim();
  if (isAdminName(raw)) return { id: ADMIN_ID, name: adminName(), title: '원장' };
  return all.find(t => t.name === raw) || all.find(t => `${t.name} ${t.title}` === raw || cut(t.name) === cut(raw));
};
const allClasses = async () => (await q('select id, data from classes')).rows.map(r => ({ id: r.id, ...r.data }));
const classMembers = c => [...((c && c.teacherIds) || []), ...((c && c.assistantIds) || [])];
const classTeachers = (classes, names) => [...new Set(names.flatMap(n => classMembers(classes.find(c => c.name === n))))];
/* 수업 담당 강사가 바뀌면 그 수업 학생들의 담당에도 반영 */
async function syncClassTeachers(name, oldIds, newIds) {
  const classes = await allClasses();
  const rows = (await q(`select id, data from students where coalesce(data->>'roster','study') = 'study'`)).rows.filter(r => classesOf(r.data).includes(name));
  for (const r of rows) {
    const keep = (r.data.teacherIds || []).filter(id => !oldIds.includes(id));
    const ids = [...new Set([...keep, ...classTeachers(classes, classesOf(r.data)), ...newIds])];
    await q('update students set data = jsonb_set(data, \'{teacherIds}\', $2::jsonb) where id=$1', [r.id, JSON.stringify(ids)]);
  }
}
app.get('/api/classes', wrap(async (req, res) => res.json(await allClasses())));
app.post('/api/classes/bulk', adminOnly, wrap(async (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows.slice(0, 300) : [];
  const classes = await allClasses();
  let added = 0, updated = 0; const unknown = new Set();
  for (const raw of rows) {
    const name = T.normCls(str(raw && raw.name, 100)); if (!name) continue;
    /* 강사 칸·조교 칸 어디에 적어도 '강사 관리'의 구분(강사/조교)대로 나눠 넣음 */
    const names = [raw.teachers, raw.assistants].flatMap(x => String(x || '').split(/[\/,·]+/)).map(x => x.trim()).filter(Boolean);
    const ids = [], aids = []; for (const n of names) { const t = teacherByName(n); if (!t) unknown.add(n); else (t.title === '조교' ? aids : ids).push(t.id); }
    const pc = T.parseClass(name);
    const d = { name, day: str(raw.day, 50) || pc.day, time: str(raw.time, 50) || pc.time, teacherIds: [...new Set(ids)], assistantIds: [...new Set(aids)] };
    const old = classes.find(c => c.name === name);
    if (old) { await q('update classes set data=$2 where id=$1', [old.id, d]); updated++; await syncClassTeachers(name, classMembers(old), classMembers(d)); }
    else { const id = newId(); await q('insert into classes(id,data) values($1,$2)', [id, d]); classes.push({ id, ...d }); added++; await syncClassTeachers(name, [], classMembers(d)); }
  }
  res.json({ added, updated, unknown: [...unknown] });
}));
app.post('/api/classes/delete', adminOnly, wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String).slice(0, 1000) : [];
  const r = ids.length ? await q('delete from classes where id = any($1::text[])', [ids]) : { rowCount: 0 };
  res.json({ deleted: r.rowCount });
}));
/* 수업 하나의 조교 지정 */
app.put('/api/classes/:id/assistants', adminOnly, wrap(async (req, res) => {
  const r = await q('select data from classes where id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ error: '수업을 찾을 수 없습니다.' });
  const old = r.rows[0].data;
  const aids = [...new Set((Array.isArray(req.body && req.body.assistantIds) ? req.body.assistantIds : []).map(String))].filter(id => (TEACHERS.get(id) || {}).title === '조교');
  const d = { ...old, assistantIds: aids };
  await q('update classes set data=$2 where id=$1', [req.params.id, d]);
  await syncClassTeachers(old.name, classMembers(old), classMembers(d));
  res.json({ id: req.params.id, ...d });
}));
app.delete('/api/classes/:id', adminOnly, wrap(async (req, res) => {
  await q('delete from classes where id=$1', [req.params.id]); res.json({ ok: true });
}));

app.post('/api/students/bulk', wrap(async (req, res) => {
  const list = Array.isArray(req.body && req.body.students) ? req.body.students.slice(0, 1000) : [];
  const have = new Set((await q('select data from students')).rows.map(r => (r.data.name || '') + '|' + (r.data.school || '') + '|' + (r.data.roster || 'study')));
  let added = 0, skipped = 0;
  const classes = await allClasses();
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const raw of list) {
      if (raw && raw.teacherNames) raw.teacherIds = String(raw.teacherNames).split(/[\/,·]+/).map(n => n.trim()).filter(Boolean)
        .map(teacherByName).filter(Boolean).map(t => t.id);
      raw.roster = req.body.roster;
      const d = cleanStudent(raw); const k = d.name + '|' + d.school + '|' + d.roster;
      if (!d.teacherIds.length) d.teacherIds = classTeachers(classes, classesOf(d)); // 수업명으로 담당 강사 자동
      if (!isAdmin(req)) d.teacherIds = [req.user.tid];
      if (!d.name || have.has(k)) { skipped++; continue; }
      have.add(k); await client.query('insert into students(id,data) values($1,$2)', [newId(), d]); added++;
    }
    await client.query('commit');
  } catch (e) { await client.query('rollback'); throw e; } finally { client.release(); }
  res.json({ added, skipped });
}));
/* ---------- ACA365 명단 맞추기 (원장) ----------
   ACA365에서 읽어 온 재원생 명단(이름·학교·학년·수업명·학부모 번호)과 학습관리 명단을 비교해
   새 학생 추가 · 바뀐 학교/학년/수업/번호 반영 · 없는 수업 등록. dry=true면 무엇이 바뀌는지만 알려 줌.
   명단에 없는 재원생은 알려만 주고, retire=true일 때만 퇴원 처리. 시험대비 명단은 건드리지 않음. */
const digits = v => String(v || '').replace(/\D/g, '');
async function acaPlan(rowsIn) {
  const seen = new Set(), rows = [];
  for (const r of rowsIn) {
    const d = { name: str(r && r.name, 100), school: str(r && r.school, 100), grade: str(r && r.grade, 100), phone: str(String((r && r.phone) || '').split(',')[0], 100) };
    d.cls = ''; for (const c of classesOf({ cls: str(r && r.cls, 1000) })) { const n = d.cls ? d.cls + ', ' + c : c; if (n.length <= 400) d.cls = n; }
    const k = nrm(d.name) + '|' + nrm(d.school);
    if (!d.name || seen.has(k)) continue;
    seen.add(k); rows.push(d);
  }
  const classes = await allClasses();
  const cur = (await q(`select id, data from students where coalesce(data->>'roster','study') = 'study'`)).rows.map(stuRow);
  const used = new Set(), add = [], update = [];
  let same = 0;
  const countIn = n => rows.filter(r => nrm(r.name) === nrm(n)).length;
  for (const r of rows) {
    /* 이름+학교가 같은 학생, 없으면 같은 이름이 양쪽에 한 명뿐일 때(진학으로 학교가 바뀐 경우) */
    let old = cur.find(c => !used.has(c.id) && nrm(c.name) === nrm(r.name) && nrm(c.school) === nrm(r.school));
    if (!old && countIn(r.name) === 1) { const c = cur.filter(c => !used.has(c.id) && nrm(c.name) === nrm(r.name)); if (c.length === 1) old = c[0]; }
    if (!old) { add.push(r); continue; }
    used.add(old.id);
    const ch = [];
    if (nrm(old.school) !== nrm(r.school) && r.school) ch.push(['school', '학교', old.school || '', r.school]);
    if (nrm(old.grade) !== nrm(r.grade) && r.grade) ch.push(['grade', '학년', old.grade || '', r.grade]);
    if (classesOf(old).join('|') !== classesOf(r).join('|')) ch.push(['cls', '수업', classesOf(old).map(T.clsLabel).join(', ') || '없음', classesOf(r).map(T.clsLabel).join(', ') || '없음']);
    if (r.phone && digits(old.phone) !== digits(r.phone)) ch.push(['phone', '학부모 번호', old.phone || '없음', r.phone]);
    if ((old.status || '재원') !== '재원') ch.push(['status', '상태', old.status, '재원']);
    if (ch.length) update.push({ id: old.id, name: old.name, old, row: r, changes: ch }); else same++;
  }
  const missing = cur.filter(c => !used.has(c.id) && (c.status || '재원') === '재원');
  const known = new Set(classes.map(c => c.name));
  const newClasses = [...new Set(rows.flatMap(r => classesOf(r)))].filter(n => !known.has(n)).sort((a, b) => a.localeCompare(b, 'ko'));
  return { rows, classes, add, update, same, missing, newClasses };
}
app.post('/api/students/sync', adminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const list = Array.isArray(b.rows) ? b.rows.slice(0, 2000) : [];
  if (!list.length) return res.status(400).json({ error: '받은 명단이 비어 있습니다.' });
  const p = await acaPlan(list);
  const brief = s => ({ id: s.id, name: s.name, school: s.school, grade: s.grade, cls: classesOf(s).map(T.clsLabel).join(', ') });
  const out = { total: p.rows.length, add: p.add.map(brief), update: p.update.map(u => ({ id: u.id, name: u.name, changes: u.changes.map(c => ({ what: c[1], from: c[2], to: c[3] })) })),
    same: p.same, missing: p.missing.map(brief), newClasses: p.newClasses };
  if (b.dry) return res.json({ dry: true, ...out });
  /* 없는 수업부터 등록 (담당 강사는 '수업 정보'에서 지정) */
  for (const name of p.newClasses) { const pc = T.parseClass(name); const d = { name, day: pc.day, time: pc.time, teacherIds: [], assistantIds: [] }; await q('insert into classes(id,data) values($1,$2)', [newId(), d]); p.classes.push(d); }
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const r of p.add) {
      const d = cleanStudent({ ...r, roster: 'study', status: '재원' });
      d.teacherIds = classTeachers(p.classes, classesOf(d));
      await client.query('insert into students(id,data) values($1,$2)', [newId(), d]);
    }
    for (const u of p.update) {
      const patch = {};
      for (const c of u.changes) patch[c[0]] = c[0] === 'status' ? '재원' : u.row[c[0]];
      if ('cls' in patch) { const t = classTeachers(p.classes, classesOf(u.row)); if (t.length) patch.teacherIds = t; } // 수업이 바뀌면 담당 강사도 수업 기준으로
      await client.query('update students set data = data || $2::jsonb, updated_at=now() where id=$1', [u.id, JSON.stringify(patch)]);
    }
    if (b.retire) for (const m of p.missing) await client.query(`update students set data = data || '{"status":"퇴원"}'::jsonb, updated_at=now() where id=$1`, [m.id]);
    await client.query('commit');
  } catch (e) { await client.query('rollback'); throw e; } finally { client.release(); }
  res.json({ dry: false, retired: b.retire ? p.missing.length : 0, ...out });
}));

/* 수업 명단 → 시험대비 명단으로 학생 가져오기 */
/* 수업 명단 → 시험대비 명단
   중등~고1: 학생 하나 = 시험대비 하나 (수업 정보 미반영)
   고2부터: 수업마다 시험대비 하나 (수업명에서 과목, 수업 담당 강사 반영) */
function examPlan(src, classes) {
  const base = { name: src.name, school: src.school, grade: src.grade, phone: src.phone, status: '재원', roster: 'exam' };
  const cl = T.isUpper(src) ? classesOf(src) : [];
  if (!cl.length) return [{ ...base, examSubject: '', teacherIds: [] }];
  return cl.map(n => ({ ...base, examSubject: T.subjectOf(n), fromClass: n, teacherIds: (classes.find(c => c.name === n) || {}).teacherIds || [] }));
}
app.post('/api/students/copy', wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.slice(0, 500).map(String) : [];
  const classes = await allClasses();
  const have = new Set((await q(`select data from students where data->>'roster' = 'exam'`)).rows.map(r => (r.data.name || '') + '|' + (r.data.school || '') + '|' + (r.data.examSubject || '')));
  let added = 0, skipped = 0;
  for (const id of ids) {
    const src = await getStudent(id);
    if (!canSee(req, src) || (src.roster || 'study') !== 'study') { skipped++; continue; }
    for (const p of examPlan(src, classes)) {
      const k = p.name + '|' + (p.school || '') + '|' + (p.examSubject || '');
      if (have.has(k)) { skipped++; continue; }
      const d = cleanStudent({ ...p, teacherIds: isAdmin(req) ? p.teacherIds : [...new Set([...p.teacherIds, req.user.tid])] });
      await q('insert into students(id,data) values($1,$2)', [newId(), d]); have.add(k); added++;
    }
  }
  res.json({ added, skipped });
}));
app.put('/api/students/:id', wrap(async (req, res) => {
  const d = cleanStudent(req.body || {}); if (!d.name) return res.status(400).json({ error: '이름을 입력해 주세요.' });
  const cur = await getStudent(req.params.id);
  if (!canSee(req, cur)) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });
  d.roster = cur.roster || 'study'; // 명단 종류는 바뀌지 않음
  if (!isAdmin(req)) d.teacherIds = cur.teacherIds || []; // 담당 지정은 원장만 바꿈
  const r = await q('update students set data=$2, updated_at=now() where id=$1 returning *', [req.params.id, d]);
  if (!r.rows[0]) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });
  res.json(stuRow(r.rows[0]));
}));
app.post('/api/students/delete', adminOnly, wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String).slice(0, 2000) : [];
  const r = ids.length ? await q('delete from students where id = any($1::text[])', [ids]) : { rowCount: 0 };
  res.json({ deleted: r.rowCount });
}));
app.delete('/api/students/:id', adminOnly, wrap(async (req, res) => { await q('delete from students where id=$1', [req.params.id]); res.json({ ok: true }); }));

/* records */
app.get('/api/records', wrap(async (req, res) => {
  if (!req.query.studentId) return res.status(400).json({ error: 'studentId가 필요합니다.' });
  if (!canSee(req, await getStudent(String(req.query.studentId)))) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });
  const r = await q('select * from records where student_id=$1 order by date desc, created_at desc limit 1000', [req.query.studentId]);
  const mine = await myClasses(req);
  res.json(r.rows.map(recRow).filter(x => recVisible(req, x, mine)));
}));
app.post('/api/records', wrap(async (req, res) => {
  const b = req.body || {};
  const stu = await getStudent(String(b.studentId || ''));
  if (!canSee(req, stu)) return res.status(400).json({ error: '학생을 찾을 수 없습니다.' });
  const d = cleanRecord(b); if (!d.date) return res.status(400).json({ error: '날짜가 올바르지 않습니다.' });
  d.studentName = stu.name; d.sendStatus = null;
  d.mode = stu.roster === 'exam' ? 'exam' : 'study';
  const mineR = await myClasses(req);
  const cl = classesOf(stu).filter(n => !mineR || mineR.has(n)); // 강사는 본인 수업 중에서
  d.cls = d.mode === 'study' && cl.length === 1 ? cl[0] : '';
  if (d.mode === 'exam') d.examSubject = str(stu.examSubject, 200);
  d.teacher = req.user.name; d.createdBy = req.user.tid || 'admin'; // 작성자 = 로그인한 사람
  d.lead = await leadForRec(stu, req.user.tid, d.cls); // 메시지 '담당 선생님'
  let r;
  const same = d.mode === 'exam' && (await q(`select id from records where student_id=$1 and date=$2 and data->>'mode' = 'exam' and not sent order by created_at desc limit 1`, [stu.id, d.date])).rows[0];
  if (same) { // 자습 탭에서 먼저 생긴 오늘 시험대비 기록에 이어서 씀 (자습 태도는 그대로)
    if (!Array.isArray(b.checks)) delete d.checks;
    r = await q('update records set data = data || $2::jsonb, updated_at=now() where id=$1 returning *', [same.id, JSON.stringify(d)]);
  } else r = await q('insert into records(id,student_id,date,sent,data) values($1,$2,$3,false,$4) returning *', [newId(), stu.id, d.date, d]);
  if (d.mode === 'exam') { // 시험 정보는 학생에도 저장해 다음 기록 때 자동으로 채움
    const ex = {}; if (Array.isArray(d.books)) { const n = d.books.map(x => x.name).filter(Boolean); if (n.length) ex.examBooks = n; }
    if (Object.keys(ex).length) await q('update students set data = data || $2::jsonb where id=$1', [stu.id, JSON.stringify(ex)]);
  }
  res.json(recRow(r.rows[0]));
}));
/* 반별 수업 기록: 반 공통(과목·진도·학습 내용·다음 과제·테스트)은 한 번만 쓰고 학생별로 출결·과제·점수·코멘트만 */
app.get('/api/class-last', wrap(async (req, res) => {
  const cls = str(req.query.cls, 200);
  if (!cls) return res.json(null);
  const mine0 = await myClasses(req);
  if (mine0 && !mine0.has(cls)) return res.json(null); // 본인 담당 수업만
  const r = await q(`select r.student_id, r.data from records r where r.data->>'cls' = $1 and coalesce(r.data->>'mode','study') = 'study'
    order by r.date desc, r.created_at desc limit 20`, [cls]);
  for (const row of r.rows) {
    if (!canSee(req, await getStudent(row.student_id))) continue;
    const d = row.data;
    return res.json({ date: d.date, subj: d.subj, unit: d.unit, body: d.body, next: d.next, testName: d.testName, max: d.max, teacher: d.teacher });
  }
  res.json(null);
}));
app.post('/api/records/class', wrap(async (req, res) => {
  const b = req.body || {};
  const cls = str(b.cls, 200);
  if (!cls) return res.status(400).json({ error: '반 이름이 없습니다.' });
  const mine = await myClasses(req);
  if (mine && !mine.has(cls)) return res.status(403).json({ error: '본인이 담당한 수업만 반별 기록을 쓸 수 있습니다.' });
  const items = Array.isArray(b.items) ? b.items.slice(0, 100) : [];
  if (!items.length) return res.status(400).json({ error: '학생이 없습니다.' });
  const c = b.common || {};
  const out = [];
  for (const it of items) {
    const stu = await getStudent(String(it.studentId || ''));
    if (!canSee(req, stu) || (stu.roster || 'study') !== 'study') continue;
    const d = cleanRecord({ date: b.date, subj: c.subj, unit: c.unit, body: c.body, next: c.next, testName: c.testName, max: c.max,
      att: it.att, hwRate: it.hwRate, score: it.score, mood: it.mood, cmt: it.cmt, cls });
    if (!d.date) return res.status(400).json({ error: '날짜가 올바르지 않습니다.' });
    d.studentName = stu.name; d.sendStatus = null; d.mode = 'study';
    d.lead = await leadForRec(stu, req.user.tid, cls);
    d.teacher = req.user.name; d.createdBy = req.user.tid || 'admin';
    const r = await q('insert into records(id,student_id,date,sent,data) values($1,$2,$3,false,$4) returning *', [newId(), stu.id, d.date, d]);
    out.push(recRow(r.rows[0]));
  }
  res.json({ records: out });
}));
app.put('/api/records/:id', wrap(async (req, res) => {
  const old = await recordFor(req, req.params.id);
  if (!old) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  const d = cleanRecord(req.body || {}); if (!d.date) return res.status(400).json({ error: '날짜가 올바르지 않습니다.' });
  d.mode = old.mode || 'study'; // 기록 종류·작성자는 그대로
  d.cls = old.cls || '';
  const r = await q('update records set data = data || $2::jsonb, date=$3, updated_at=now() where id=$1 returning *', [req.params.id, JSON.stringify(d), d.date]);
  if (!r.rows[0]) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  res.json(recRow(r.rows[0]));
}));
app.delete('/api/records/:id', wrap(async (req, res) => {
  if (!await recordFor(req, req.params.id)) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  await q('delete from records where id=$1', [req.params.id]); res.json({ ok: true });
}));

/* 직접 보낸 경우(복사·붙여넣기) 전송 표시 */
/* ---------- 자습 관리 (시험대비 명단) ---------- */
const SELF_KEYS = Object.keys(T.SELF);
/* 자습 시간 = 오늘의 시험대비 보강 시간 (매주 반복·직전보강 포함) */
async function selfSlotsToday(user) {
  const td = todayYmd(), dow = MK.dowOf(td), slots = [];
  const occurs = x => x.repeat ? (x.date <= td && (x.until || x.date) >= td && MK.dowOf(x.date) === dow) : x.date === td;
  for (const x of await makeupsFor(user, '0000-00-00', false)) {
    if (x.kind !== 'exam' || !x.time || !occurs(x)) continue;
    slots.push({ name: x.name, studentId: x.studentId || '', start: x.time, end: MK.endOf(td, x.time, x.dur).time, kind: 'exam' });
  }
  const finals = (await q(`select * from makeups where data->>'kind' = 'final' and date=$1 and coalesce(data->>'deleted','') <> 'true'`, [td])).rows.map(mkRow).filter(x => x.time);
  if (finals.length) {
    const roster = await examRoster(user);
    for (const x of finals) for (const n of examNames({ school: x.school, grade: x.grade, subject: x.subject }, roster))
      slots.push({ name: n, studentId: '', start: x.time, end: MK.endOf(td, x.time, x.dur).time, kind: 'final', school: x.school });
  }
  return slots;
}
app.get('/api/self', wrap(async (req, res) => {
  const date = DATE_RE.test(req.query.date) ? req.query.date : todayYmd();
  const r = await q(`select * from records where date=$1 and data->>'mode' in ('exam','self') order by created_at`, [date]);
  const out = [];
  for (const row of r.rows) { const x = recRow(row); if (isAdmin(req) || canSee(req, await getStudent(x.studentId))) out.push(x); }
  res.json({ date, records: out, slots: date === todayYmd() ? await selfSlotsToday(req.user) : [] });
}));
async function selfRecordFor(req, studentId, create) {
  const stu = await getStudent(String(studentId || ''));
  if (!canSee(req, stu) || stu.roster !== 'exam') return { err: '학생을 찾을 수 없습니다.' };
  const date = todayYmd();
  const cur = (await q(`select * from records where student_id=$1 and date=$2 and data->>'mode' = 'exam' and not sent order by created_at desc limit 1`, [stu.id, date])).rows[0];
  if (cur || !create) return { stu, rec: cur ? recRow(cur) : null };
  const slot = /^\d{2}:\d{2}~\d{2}:\d{2}$/.test(String(req.body && req.body.slot || '')) ? req.body.slot : ''; // 화면이 알려 준 오늘 보강 시간
  const d = { mode: 'exam', date, checks: [], selfNote: '', att: '출석', examSubject: str(stu.examSubject, 200), studentName: stu.name, sendStatus: null,
    selfSlot: slot, walkIn: !slot,
    teacher: req.user.name, teacherName: req.user.plain || req.user.name, createdBy: req.user.tid || 'admin' };
  d.lead = await leadOf(stu, req.user.tid);
  const ins = await q('insert into records(id,student_id,date,sent,data) values($1,$2,$3,false,$4) returning *', [newId(), stu.id, date, d]);
  return { stu, rec: recRow(ins.rows[0]) };
}
app.post('/api/self/check', wrap(async (req, res) => {
  const b = req.body || {};
  if (!SELF_KEYS.includes(b.status)) return res.status(400).json({ error: '자습 상태를 골라 주세요.' });
  const { err, rec } = await selfRecordFor(req, b.studentId, true);
  if (err) return res.status(404).json({ error: err });
  const checks = [...(rec.checks || []), { at: Date.now(), s: b.status, by: req.user.name }].slice(-30);
  res.json(await patchRecord(rec.id, { checks }));
}));
app.post('/api/self/undo', wrap(async (req, res) => {
  const { err, rec } = await selfRecordFor(req, (req.body || {}).studentId, false);
  if (err || !rec) return res.status(404).json({ error: err || '되돌릴 기록이 없습니다.' });
  const checks = (rec.checks || []).slice(0, -1);
  const empty = !checks.length && !rec.selfNote && !rec.body && !rec.cmt && !T.booksOf(rec).length && (rec.score === null || rec.score === undefined) && !rec.next;
  if (empty) { await q('delete from records where id=$1', [rec.id]); return res.json({ deleted: rec.id }); }
  res.json(await patchRecord(rec.id, { checks }));
}));
app.post('/api/self/note', wrap(async (req, res) => {
  const b = req.body || {};
  const note = str(b.note, 1000);
  const { err, rec } = await selfRecordFor(req, b.studentId, !!note);
  if (err) return res.status(404).json({ error: err });
  if (!rec) return res.json(null);
  res.json(await patchRecord(rec.id, { selfNote: note }));
}));
app.post('/api/self/skip', wrap(async (req, res) => {
  const b = req.body || {};
  const ids = (Array.isArray(b.ids) ? b.ids : [b.studentId]).map(String).slice(0, 20);
  let last = null;
  for (const id of ids) {
    const stu = await getStudent(id);
    if (!canSee(req, stu) || stu.roster !== 'exam') continue;
    const r = await q(`update students set data = data || $2::jsonb where id=$1 returning *`, [id, JSON.stringify(b.on === false ? { selfSkip: '' } : { selfSkip: todayYmd(), selfWalkIn: '' })]);
    last = stuRow(r.rows[0]);
  }
  if (!last) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });
  res.json(last);
}));
app.post('/api/self/walkin', wrap(async (req, res) => {
  const b = req.body || {};
  const stu = await getStudent(String(b.studentId || ''));
  if (!canSee(req, stu) || stu.roster !== 'exam') return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });
  const v = b.on === false ? '' : todayYmd();
  const r = await q(`update students set data = jsonb_set(data, '{selfWalkIn}', to_jsonb($2::text)) where id=$1 returning *`, [stu.id, v]);
  res.json(stuRow(r.rows[0]));
}));
/* 자습 시간 일괄 등록: 이름 · (학교) · 자습 시간 — 같은 학생의 시험대비 항목 모두에 넣음 */
app.post('/api/self/times', adminOnly, wrap(async (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows.slice(0, 500) : [];
  const all = (await q(`select id, data from students where data->>'roster' = 'exam'`)).rows;
  let updated = 0; const notFound = [], bad = [];
  for (const x of rows) {
    const name = str(x && x.name, 100), school = str(x && x.school, 100), times = str(x && x.times, 200);
    if (!name) continue;
    if (times && !T.parseSelfTimes(times).length) { bad.push(name); continue; }
    const hit = all.filter(r => r.data.name === name && (!school || (r.data.school || '') === school));
    if (!hit.length) { notFound.push(name); continue; }
    for (const r of hit) await q(`update students set data = jsonb_set(data, '{selfTimes}', to_jsonb($2::text)) where id=$1`, [r.id, times]);
    updated++;
  }
  res.json({ updated, notFound, bad });
}));

/* 조교는 기록만, 전송은 강사·원장 */
const isAssistant = req => req.user.role !== 'admin' && (TEACHERS.get(req.user.tid) || {}).title === '조교';
app.use(['/api/records/:id/mark', '/api/records/:id/send', '/api/send-batch'], (req, res, next) =>
  isAssistant(req) ? res.status(403).json({ error: '조교는 전송할 수 없습니다. 담당 강사나 원장님이 확인 후 보냅니다.' }) : next());
app.post('/api/records/:id/mark', wrap(async (req, res) => {
  if (!await recordFor(req, req.params.id)) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  const sent = !!(req.body && req.body.sent);
  const method = req.body && req.body.method === 'phone' ? 'phone' : 'manual';
  if (sent) await appendLog(req.params.id, { at: Date.now(), by: req.user.name, method, ok: true });
  const out = await patchRecord(req.params.id, sent ? { sentAt: Date.now(), sentBy: req.user.name, sendMethod: method, sendStatus: 'ok', sendError: null } : { sentAt: null, sendMethod: null, sendStatus: null }, sent);
  if (!out) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  res.json(out);
}));

/* 알림톡 발송 */
app.post('/api/records/:id/send', wrap(async (req, res) => {
  if (!ALIM_ON) return res.status(400).json({ error: '알림톡 설정이 아직 끝나지 않았습니다.' });
  if (!await recordFor(req, req.params.id)) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  const r = await sendOne(req.params.id, !!(req.body && req.body.force), req.user);
  res.status(r.ok ? 200 : r.already ? 409 : 502).json(r);
}));
app.post('/api/records/:id/check', wrap(async (req, res) => {
  if (!ALIM_ON) return res.status(400).json({ error: '알림톡 설정이 아직 끝나지 않았습니다.' });
  const rec = await recordFor(req, req.params.id);
  if (!rec) return res.status(404).json({ error: '기록을 찾을 수 없습니다.' });
  try { res.json(await checkDelivery(rec)); }
  catch (e) { res.status(502).json({ error: '솔라피에서 결과를 가져오지 못했습니다. 잠시 후 다시 해 주세요.' }); }
}));
app.post('/api/send-batch', wrap(async (req, res) => {
  if (!ALIM_ON) return res.status(400).json({ error: '알림톡 설정이 아직 끝나지 않았습니다.' });
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.slice(0, 300) : [];
  const results = [];
  for (const id of ids) {
    if (!await recordFor(req, String(id))) { results.push({ id, ok: false, error: '기록을 찾을 수 없습니다.' }); continue; }
    results.push(await sendOne(String(id), false, req.user));
  }
  res.json({ results, ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length });
}));

/* 전송 내역: 원장은 전체, 강사는 담당 학생 */
app.get('/api/sendlog', wrap(async (req, res) => {
  const days = Math.min(3650, Math.max(1, Number(req.query.days) || 30));
  const since = Date.now() - days * 864e5;
  const params = [since];
  let where = `((data->>'sentAt')::bigint > $1 or (data->>'failedAt')::bigint > $1 or (data->>'sendStatus') = 'failed')`;
  if (!isAdmin(req)) { params.push(req.user.tid); where += ` and student_id in (select id from students where data->'teacherIds' ? $${params.length})`; }
  else if (req.query.teacher) { params.push(String(req.query.teacher)); where += ` and student_id in (select id from students where data->'teacherIds' ? $${params.length})`; }
  const r = await q(`select * from records where ${where}
    order by greatest(coalesce((data->>'sentAt')::bigint, 0), coalesce((data->>'failedAt')::bigint, 0)) desc limit 1000`, params);
  const mine = await myClasses(req);
  res.json(r.rows.map(recRow).filter(x => recVisible(req, x, mine)));
}));

/* ---------- 보강 일정 (평상시 보강 / 시험대비 보강) ---------- */
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const okDate = d => { if (!DATE_RE.test(d)) return false; const p = d.split('-').map(Number), t = new Date(p[0], p[1] - 1, p[2]); return t.getMonth() === p[1] - 1 && t.getDate() === p[2]; };
const mkRow = r => ({ id: r.id, date: r.date, time: r.time, ...r.data, createdAt: +r.created_at, updatedAt: +r.updated_at });
/* 원장은 전체, 강사·조교는 본인이 넣은 일정과 담당 학생의 일정 */
/* withFinal: 직전보강(시험 일정에서 자동으로 잡힌 것)도 포함 — 캘린더용. 직전보강은 지금 명단으로 인원을 다시 계산 */
async function makeupsFor(user, since, withFinal) {
  since = since || '0000-00-00';
  let rows = (await q(`select * from makeups where (date >= $1 or data->>'until' >= $1) and coalesce(data->>'deleted','') <> 'true' order by date, time`, [since])).rows.map(mkRow);
  const finals = rows.filter(x => x.kind === 'final');
  rows = rows.filter(x => x.kind !== 'final');
  if (user.role !== 'admin') {
    const mine = new Set((await q(`select id from students where data->'teacherIds' ? $1`, [user.tid])).rows.map(r => r.id));
    rows = rows.filter(x => x.createdBy === user.tid || x.tid === user.tid || (x.studentId && mine.has(x.studentId)));
  }
  if (withFinal && finals.length) {
    const roster = await examRoster(user);
    for (const x of finals) {
      const ex = { school: x.school, grade: x.grade, subject: x.subject };
      const names = examNames(ex, roster);
      if (user.role !== 'admin' && !names.length) continue;
      rows.push({ ...x, memo: finalMemo(x.examDate, names) });
    }
    rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  }
  return rows;
}
/* ---------- 시험대비 기간 · 시험 일정 · 직전보강 ---------- */
const todayYmd = () => MK.ymd(new Date());
const examPeriod = () => { const p = S.examPeriod; return p && okDate(p.start) && okDate(p.end) && p.start <= p.end ? { start: p.start, end: p.end } : null; };
const activePeriod = () => { const p = examPeriod(); return p && p.end >= todayYmd() ? p : null; };
const nrm = v => String(v || '').replace(/\s/g, '').toLowerCase();
const subjHit = (a, b) => { a = nrm(a); b = nrm(b); return !!a && !!b && (a === b || a.includes(b) || b.includes(a)); };
/* 시험대비 명단의 재원 학생 (강사·조교는 본인 담당만) */
async function examRoster(user) {
  const rows = (await q(`select * from students where data->>'roster' = 'exam'`)).rows.map(stuRow).filter(s => (s.status || '재원') === '재원');
  return user.role === 'admin' ? rows : rows.filter(s => (s.teacherIds || []).includes(user.tid));
}
/* 그 학교·학년에서 해당 과목을 듣는 학생 이름 (같은 학생이 두 번 잡히지 않게) */
function examNames(ex, roster) {
  const seen = new Set();
  return roster.filter(s => nrm(s.school) === nrm(ex.school) && nrm(s.grade) === nrm(ex.grade) && subjHit(s.examSubject, ex.subject))
    .map(s => s.name).filter(n => n && !seen.has(n) && seen.add(n)).sort((a, b) => a.localeCompare(b, 'ko'));
}
const finalMemo = (examDate, names) => `시험 ${MK.fmtDay(examDate)}` + (names.length ? ` · ${names.length}명: ${names.join(', ')}` : '');
const exRow = r => ({ id: r.id, date: r.date, ...r.data });
async function removeMakeup(id) {
  if (GCAL) { // 구글 캘린더에서 지운 뒤에 완전히 지움
    await q(`update makeups set data = data || '{"deleted":true,"gSynced":false}'::jsonb, updated_at=now() where id=$1`, [id]);
    await syncSoon(id);
  } else await q('delete from makeups where id=$1', [id]);
}
/* 시험 일정에 시간이 들어가면 전날 직전보강을 캘린더 일정으로 만들고, 시간이 비면 없앰 */
async function syncFinal(ex) {
  const old = (await q('select * from makeups where id=$1', [ex.id])).rows[0];
  if (!ex.time) { if (old) await removeMakeup(ex.id); return; }
  const names = examNames(ex, await examRoster({ role: 'admin' }));
  const d = { kind: 'final', name: [ex.school, ex.grade, ex.subject].filter(Boolean).join(' '), school: ex.school, grade: ex.grade, subject: ex.subject, examDate: ex.date,
    memo: finalMemo(ex.date, names), dur: ex.dur || 120, studentId: '', createdBy: ADMIN_ID, teacher: '원장', seq: old ? ((old.data.seq || 0) + 1) : 0, gSynced: false, deleted: false };
  await q(`insert into makeups(id,date,time,data) values($1,$2,$3,$4)
    on conflict (id) do update set date=excluded.date, time=excluded.time, data=excluded.data, updated_at=now()`, [ex.id, MK.shift(ex.date, -1), ex.time, d]);
  await syncSoon(ex.id);
}
app.get('/api/exam-period', (req, res) => res.json({ period: examPeriod() }));
app.put('/api/exam-period', adminOnly, wrap(async (req, res) => {
  const b = req.body || {}, old = examPeriod();
  if (b.off) { await saveSetting('examPeriod', null); return res.json({ period: null }); }
  if (!okDate(b.start) || !okDate(b.end)) return res.status(400).json({ error: '시작일과 끝나는 날을 넣어 주세요.' });
  if (b.start > b.end) return res.status(400).json({ error: '끝나는 날이 시작일보다 빠릅니다.' });
  await saveSetting('examPeriod', { start: b.start, end: b.end });
  /* 이 기간에 걸어 둔 매주 보강을 새 기간에 맞춤 (끝나는 날, 그리고 시작일이 뒤로 가면 첫 날짜도) */
  const rows = (await q(`select * from makeups where data->>'repeat' = 'true' and coalesce(data->>'deleted','') <> 'true' and data->>'until' >= $1`, [old ? old.end : todayYmd()])).rows.map(mkRow);
  for (const x of rows) {
    const date = x.date < b.start ? MK.firstDow(b.start, MK.dowOf(x.date)) : x.date;
    await q('update makeups set date=$2, data = data || $3::jsonb, updated_at=now() where id=$1', [x.id, date, JSON.stringify({ until: b.end, seq: (x.seq || 0) + 1, gSynced: false })]);
  }
  pollGcal();
  res.json({ period: examPeriod(), moved: rows.length });
}));
app.get('/api/exams', wrap(async (req, res) => {
  const roster = await examRoster(req.user);
  const rows = (await q('select * from exams where date >= $1 order by date', [todayYmd()])).rows.map(exRow);
  const out = [];
  for (const ex of rows) {
    const names = examNames(ex, roster);
    if (!isAdmin(req) && !names.length) continue;
    out.push({ id: ex.id, school: ex.school, grade: ex.grade, subject: ex.subject, date: ex.date, finalDate: MK.shift(ex.date, -1), time: ex.time || '', dur: ex.dur || 120, names });
  }
  out.sort((a, b) => (a.finalDate + (a.time || '99') + a.school + a.grade).localeCompare(b.finalDate + (b.time || '99') + b.school + b.grade, 'ko'));
  res.json(out);
}));
function cleanExam(b, old) {
  const d = { school: str(b.school !== undefined ? b.school : old && old.school, 60), grade: str(b.grade !== undefined ? b.grade : old && old.grade, 30), subject: str(b.subject !== undefined ? b.subject : old && old.subject, 60),
    time: b.time === undefined ? (old && old.time) || '' : (TIME_RE.test(b.time) ? b.time : ''), dur: Math.max(10, Math.min(600, Math.round(num(b.dur) || (old && old.dur) || 120))) };
  const date = b.date !== undefined ? b.date : old && old.date;
  if (!d.school || !d.grade) return { error: '학교와 학년을 넣어 주세요.' };
  if (!d.subject) return { error: '과목을 넣어 주세요.' };
  if (!okDate(date)) return { error: '시험 날짜를 넣어 주세요.' };
  return { d, date };
}
app.post('/api/exams', adminOnly, wrap(async (req, res) => {
  const c = cleanExam(req.body || {});
  if (c.error) return res.status(400).json({ error: c.error });
  const dup = (await q('select * from exams where date=$1', [c.date])).rows.map(exRow).some(e => nrm(e.school) === nrm(c.d.school) && nrm(e.grade) === nrm(c.d.grade) && nrm(e.subject) === nrm(c.d.subject));
  if (dup) return res.status(409).json({ error: '같은 학교·학년·과목·날짜의 시험이 이미 들어 있습니다.' });
  const id = newId();
  await q('insert into exams(id,date,data) values($1,$2,$3)', [id, c.date, c.d]);
  await syncFinal({ id, date: c.date, ...c.d });
  res.json({ ok: true, id });
}));
app.put('/api/exams/:id', adminOnly, wrap(async (req, res) => {
  const r = await q('select * from exams where id=$1', [req.params.id]);
  if (!r.rows[0]) return res.status(404).json({ error: '시험 일정을 찾을 수 없습니다.' });
  const c = cleanExam(req.body || {}, exRow(r.rows[0]));
  if (c.error) return res.status(400).json({ error: c.error });
  await q('update exams set date=$2, data=$3, updated_at=now() where id=$1', [req.params.id, c.date, c.d]);
  await syncFinal({ id: req.params.id, date: c.date, ...c.d });
  res.json({ ok: true });
}));
app.delete('/api/exams/:id', adminOnly, wrap(async (req, res) => {
  await q('delete from exams where id=$1', [req.params.id]);
  await syncFinal({ id: req.params.id, time: '' });
  res.json({ ok: true });
}));
async function makeupFor(req, id) {
  const r = await q('select * from makeups where id=$1', [id]);
  const x = r.rows[0] && mkRow(r.rows[0]);
  if (!x || x.deleted || x.kind === 'final') return null; // 직전보강은 시험 일정에서만 고침
  if (isAdmin(req) || x.createdBy === req.user.tid) return x;
  return x.studentId && canSee(req, await getStudent(x.studentId)) ? x : null;
}
/* 화면에서 해석해 보낸 값을 쓰되, 날짜·시간이 비었으면 서버가 원문을 다시 해석 */
async function cleanMakeup(req, b) {
  const raw = str(b.text, 300);
  const p = raw ? MK.parse(raw) : {};
  const d = {
    kind: ['normal', 'exam', 'consult'].includes(b.kind) ? b.kind : (p.kind || 'normal'),
    name: str(b.name, 80) || p.name || '', memo: str(b.memo, 500), raw,
    dur: Math.max(10, Math.min(600, Math.round(num(b.dur) || p.dur || 120))), studentId: '',
    tid: isAdmin(req) && (b.tid === ADMIN_ID || TEACHERS.has(String(b.tid || ''))) ? String(b.tid) : '' // 담당 강사를 직접 정한 경우 (원장만)
  };
  const date = okDate(b.date) ? b.date : (p.date || ''), time = TIME_RE.test(b.time) ? b.time : (p.time || '');
  if (!d.name) return { error: d.kind === 'consult' ? '누구 상담인지 이름을 적어 주세요. (예: 김민수 어머니 12/24 오후 4시 전화 상담)' : '누구 보강인지 이름을 적어 주세요. (예: 김민수 12/24 저녁 7시 보강)' };
  if (!date) return { error: '날짜를 알 수 없습니다. (예: 12/24, 다음주 목요일, 내일)' };
  if (!time) return { error: '시간을 알 수 없습니다. (예: 저녁 7시, 오후 3시 반, 19:30)' };
  if (b.studentId) { const stu = await getStudent(String(b.studentId)); if (canSee(req, stu)) d.studentId = stu.id; }
  return { d, date, time };
}
app.get('/api/makeups', wrap(async (req, res) => {
  const since = okDate(req.query.from) ? req.query.from : MK.ymd(new Date(Date.now() - 30 * 864e5));
  res.json(await makeupsFor(req.user, since));
}));
/* 시험대비 기간 안에서 요일만 적은 보강 → 기간 끝까지 매주 반복 (요일마다 한 건) */
async function addRepeats(req, b, res) {
  const p = activePeriod(), from = p.start > todayYmd() ? p.start : todayYmd();
  const dows = [...new Set(b.dows.map(Number).filter(n => n >= 0 && n <= 6))].slice(0, 7);
  const made = [];
  const have = (await q(`select * from makeups where data->>'repeat' = 'true' and data->>'kind' = 'exam' and coalesce(data->>'deleted','') <> 'true' and data->>'until' >= $1`, [todayYmd()])).rows.map(mkRow);
  for (const dow of dows) {
    const date = MK.firstDow(from, dow);
    if (date > p.end) return res.status(400).json({ error: `시험대비 기간(~${MK.fmtDay(p.end)}) 안에 ${MK.DOW[dow]}요일이 없습니다.` });
    const c = await cleanMakeup(req, { ...b, kind: 'exam', date });
    if (c.error) return res.status(400).json({ error: c.error });
    if (have.some(x => x.name === c.d.name && x.time === c.time && MK.dowOf(x.date) === dow)) return res.status(409).json({ error: `${c.d.name} 매주 ${MK.DOW[dow]}요일 ${MK.fmtTime(c.time)} 보강이 이미 들어 있습니다.` });
    made.push(c);
  }
  const rows = [];
  for (const c of made) {
    Object.assign(c.d, { repeat: true, until: p.end, teacher: req.user.name, createdBy: req.user.tid || ADMIN_ID, seq: 0, gSynced: false });
    const id = newId();
    await q('insert into makeups(id,date,time,data) values($1,$2,$3,$4)', [id, c.date, c.time, c.d]);
    rows.push(await syncSoon(id));
  }
  res.json({ rows });
}
app.post('/api/makeups', wrap(async (req, res) => {
  const b0 = req.body || {};
  if (b0.repeat && b0.kind === 'exam' && Array.isArray(b0.dows) && b0.dows.length && activePeriod()) return addRepeats(req, b0, res);
  const c = await cleanMakeup(req, req.body || {});
  if (c.error) return res.status(400).json({ error: c.error });
  const dup = await q(`select 1 from makeups where date=$1 and time=$2 and data->>'name'=$3 and data->>'kind'=$4 and coalesce(data->>'deleted','') <> 'true' limit 1`, [c.date, c.time, c.d.name, c.d.kind]);
  if (dup.rows[0]) return res.status(409).json({ error: `같은 이름·날짜·시간의 ${c.d.kind === 'consult' ? '상담' : '보강'}이 이미 들어 있습니다.` });
  c.d.teacher = req.user.name; c.d.createdBy = req.user.tid || ADMIN_ID; c.d.seq = 0; c.d.gSynced = false;
  const id = newId();
  await q('insert into makeups(id,date,time,data) values($1,$2,$3,$4)', [id, c.date, c.time, c.d]);
  res.json(await syncSoon(id));
}));
app.put('/api/makeups/:id', wrap(async (req, res) => {
  const old = await makeupFor(req, req.params.id);
  if (!old) return res.status(404).json({ error: '일정을 찾을 수 없습니다.' });
  const c = await cleanMakeup(req, { ...(req.body || {}), text: '' });
  if (c.error) return res.status(400).json({ error: c.error });
  const patch = { ...(isAdmin(req) && (req.body || {}).tid !== undefined ? { tid: c.d.tid } : {}), kind: c.d.kind, name: c.d.name, memo: c.d.memo, dur: c.d.dur, studentId: c.d.studentId || (c.d.name === old.name ? old.studentId || '' : ''), seq: (old.seq || 0) + 1, gSynced: false };
  const b = req.body || {}, p = activePeriod();
  let rep = b.repeat === undefined ? !!old.repeat : !!b.repeat; // 매주 반복 여부 (시험대비 보강만)
  if (c.d.kind !== 'exam') rep = false;
  if (rep && !old.repeat && !p) return res.status(400).json({ error: '시험대비 기간이 설정되어 있지 않아 매주 반복으로 바꿀 수 없습니다.' });
  patch.repeat = rep; patch.until = rep ? (old.repeat && old.until ? old.until : p.end) : null;
  if (rep && c.date > patch.until) return res.status(400).json({ error: `날짜가 시험대비 기간(~${MK.fmtDay(patch.until)})을 벗어났습니다.` });
  await q('update makeups set date=$2, time=$3, data = data || $4::jsonb, updated_at=now() where id=$1', [old.id, c.date, c.time, JSON.stringify(patch)]);
  res.json(await syncSoon(old.id));
}));
app.delete('/api/makeups/:id', wrap(async (req, res) => {
  const old = await makeupFor(req, req.params.id);
  if (!old) return res.status(404).json({ error: '일정을 찾을 수 없습니다.' });
  await removeMakeup(old.id);
  res.json({ ok: true });
}));

/* 구글 캘린더 바로 기입 (서비스 계정 키를 넣었을 때만) */
let GCAL = null, gcalErr = '';
function applyGcal() {
  GCAL = null;
  if (S.gcalKey && S.gcalCalendarId) { try { GCAL = GC.create(GC.parseKey(S.gcalKey), S.gcalCalendarId); } catch (e) { gcalErr = e.message; } }
}
async function syncMakeup(id) {
  if (!GCAL) return;
  const r = await q('select * from makeups where id=$1', [id]);
  const x = r.rows[0] && mkRow(r.rows[0]);
  if (!x || x.gSynced === true) return;
  try {
    if (x.deleted) { await GCAL.remove(id); await q('delete from makeups where id=$1', [id]); }
    else { await GCAL.upsert(x); await q(`update makeups set data = data || '{"gSynced":true,"gError":null}'::jsonb where id=$1 and coalesce((data->>'seq')::int, 0) = $2 and coalesce(data->>'deleted','') <> 'true'`, [id, x.seq || 0]); } // 그 사이 또 바뀌었으면 다음 차례에 다시
    gcalErr = '';
  } catch (e) {
    gcalErr = String(e.message).slice(0, 300);
    await q(`update makeups set data = data || $2::jsonb where id=$1`, [id, JSON.stringify({ gError: gcalErr })]);
  }
}
/* 저장 직후 바로 넣어 보고(최대 6초 기다림), 늦거나 실패하면 1분마다 다시 시도 */
async function syncSoon(id) {
  if (GCAL) await Promise.race([syncMakeup(id).catch(() => {}), new Promise(r => setTimeout(r, 6000))]);
  const r = await q('select * from makeups where id=$1', [id]);
  return r.rows[0] ? mkRow(r.rows[0]) : { id, deleted: true };
}
let gsyncing = false;
async function pollGcal() {
  if (!GCAL || gsyncing) return;
  gsyncing = true;
  try {
    const r = await q(`select id from makeups where coalesce(data->>'gSynced','false') <> 'true' order by updated_at limit 50`);
    for (const row of r.rows) await syncMakeup(row.id);
  } catch (e) { console.error('구글 캘린더 동기화 오류:', e.message); }
  finally { gsyncing = false; }
}
app.get('/api/calendar', wrap(async (req, res) => {
  const t = feedToken(isAdmin(req) ? ADMIN_ID : req.user.tid);
  const out = { feeds: { all: `/cal/${t}/all.ics`, normal: `/cal/${t}/normal.ics`, exam: `/cal/${t}/exam.ics` }, google: { on: !!GCAL } };
  if (isAdmin(req)) {
    const n = GCAL ? (await q(`select count(*)::int as n from makeups where coalesce(data->>'gSynced','false') <> 'true'`)).rows[0].n : 0;
    out.google = { on: !!GCAL, email: GCAL ? GCAL.email : '', calendarId: S.gcalCalendarId || '', error: gcalErr, waiting: n };
  }
  res.json(out);
}));
app.put('/api/calendar/google', adminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.off) {
    await saveSetting('gcalKey', null); await saveSetting('gcalCalendarId', ''); applyGcal(); gcalErr = '';
    await q(`delete from makeups where data->>'deleted' = 'true'`);
    return res.json({ ok: true, on: false });
  }
  const calendarId = str(b.calendarId, 200);
  if (!calendarId) return res.status(400).json({ error: '캘린더 ID를 넣어 주세요. (구글 캘린더 → 설정 → 캘린더 통합 → 캘린더 ID)' });
  let key;
  try { key = b.keyJson ? GC.parseKey(b.keyJson) : (S.gcalKey ? GC.parseKey(S.gcalKey) : null); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!key) return res.status(400).json({ error: '서비스 계정 키(JSON)를 붙여넣어 주세요.' });
  try { await GC.create(key, calendarId).check(); }
  catch (e) { return res.status(400).json({ error: e.message, email: key.client_email }); }
  await saveSetting('gcalKey', key); await saveSetting('gcalCalendarId', calendarId); applyGcal(); gcalErr = '';
  await q(`update makeups set data = data || '{"gSynced":false}'::jsonb where date >= $1`, [MK.ymd(new Date(Date.now() - 7 * 864e5))]); // 이미 넣어 둔 보강도 올림
  pollGcal();
  res.json({ ok: true, on: true, email: key.client_email });
}));
/* 구독 주소 새로 만들기: 예전 주소는 모두 끊김 */
app.post('/api/calendar/reset', adminOnly, wrap(async (req, res) => {
  await saveSetting('calSecret', crypto.randomBytes(32).toString('hex'));
  res.json({ ok: true });
}));

/* 엑셀 백업 */
const DELIVERY_LABEL = { kakao: '카톡 도착', sms: '문자로 도착', pending: '확인 중', unknown: '확인 중', failed: '도착 실패' };
app.get('/api/export.csv', wrap(async (req, res) => {
  const r = await q(`select r.*, s.data as s from records r left join students s on s.id = r.student_id order by r.date desc, r.created_at desc`);
  const cell = v => { v = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const head = ['구분', '시험대비 교재 진행', '날짜', '학생', '학교', '학년', '출결', '과목', '진도', '학습 내용', '보완할 부분', '테스트', '점수', '만점', '과제 수행', '다음 과제', '수업 태도', '선생님 코멘트', '작성 강사', '전송', '전송 방식', '전송 시각', '도착 결과', '보낸 사람', '담당 강사'];
  const lines = [head.join(',')];
  for (const row of r.rows) {
    const d = row.data, s = row.s || {};
    const at = d.sentAt ? new Date(d.sentAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '';
    lines.push([d.mode === 'exam' ? '시험대비' : '학습관리', T.booksText(d), row.date, s.name || d.studentName, s.school, s.grade, d.att, d.subj, d.unit, d.body, d.review, d.testName, d.score, d.max, T.hwText(d), d.next, d.mood, d.cmt, d.teacher,
      row.sent ? '완료' : '미전송', d.sendMethod === 'alimtalk' ? '알림톡' : d.sendMethod === 'phone' ? '휴대폰 문자' : d.sendMethod === 'manual' ? '직접' : '', at,
      DELIVERY_LABEL[d.delivery && d.delivery.state] || '', d.sentBy, ((s.teacherIds || []).map(id => (TEACHERS.get(id) || {}).name).filter(Boolean)).join('/')].map(cell).join(','));
  }
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('META시험공부_기록_' + day + '.csv')}`);
  res.send('﻿' + lines.join('\r\n'));
}));

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', setHeaders: (res, p) => { if (/\.(html|js|webmanifest)$/.test(p)) res.set('Cache-Control', 'no-cache'); } }));

migrate().then(loadSettings).then(() => repairClasses().catch(e => console.error('repairClasses', e))).then(() => {
  detectServerIp();
  app.listen(PORT, () => console.log(`META 시험공부 서버 실행 중: ${PORT} (알림톡 ${ALIM_ON ? '켜짐' : '꺼짐'}, 처음 설정 ${isConfigured() ? '완료' : '대기'})`));
  setInterval(pollDeliveries, Number(env.DELIVERY_POLL_MS) || 60e3); setTimeout(pollDeliveries, 5e3);
  setInterval(pollGcal, Number(env.GCAL_POLL_MS) || 60e3); setTimeout(pollGcal, 8e3);
}).catch(e => { console.error('DB 준비 실패:', e); process.exit(1); });

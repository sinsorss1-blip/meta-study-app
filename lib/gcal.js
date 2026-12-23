'use strict';
/* 구글 캘린더 바로 기입 (선택 기능)
   구글 '서비스 계정' 키로 로그인해, 그 계정에 '일정 변경' 권한으로 공유해 둔 캘린더에 일정을 넣고·고치고·지웁니다.
   일정 ID를 우리 보강 ID로 정해 두어 여러 번 보내도 일정이 겹쳐 생기지 않습니다. */
const crypto = require('crypto');
const M = require('../public/makeup.js');

const TOKEN_URL = process.env.GCAL_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API = process.env.GCAL_API_BASE || 'https://www.googleapis.com/calendar/v3';
const b64 = v => Buffer.from(v).toString('base64url');

function parseKey(json) {
  let k;
  try { k = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { throw new Error('서비스 계정 키(JSON) 형식이 올바르지 않습니다. 내려받은 파일 내용을 통째로 붙여넣어 주세요.'); }
  if (!k || !k.client_email || !k.private_key) throw new Error('서비스 계정 키에 client_email·private_key가 없습니다. 내려받은 JSON 파일 내용을 통째로 붙여넣어 주세요.');
  try { crypto.createPrivateKey(k.private_key); } catch (e) { throw new Error('서비스 계정 키의 private_key를 읽을 수 없습니다.'); }
  return { client_email: String(k.client_email), private_key: String(k.private_key) };
}

function create(key, calendarId) {
  let tok = null, exp = 0;
  async function token() {
    if (tok && Date.now() < exp - 60e3) return tok;
    const now = Math.floor(Date.now() / 1000);
    const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64(JSON.stringify({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/calendar.events', aud: TOKEN_URL, iat: now, exp: now + 3600 }));
    const sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), key.private_key).toString('base64url');
    const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }), signal: AbortSignal.timeout(10e3) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('구글 로그인 실패: ' + (j.error_description || j.error || r.status));
    tok = j.access_token; exp = Date.now() + (Number(j.expires_in) || 3600) * 1000;
    return tok;
  }
  async function call(method, path, body) {
    const r = await fetch(`${API}/calendars/${encodeURIComponent(calendarId)}${path}`, { method,
      headers: { Authorization: 'Bearer ' + await token(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10e3) });
    const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, body: j };
  }
  const why = r => {
    const m = (r.body && r.body.error && r.body.error.message) || '';
    if (r.status === 404) return '캘린더를 찾을 수 없습니다. 캘린더 ID와, 서비스 계정 이메일에 캘린더를 공유했는지 확인해 주세요.';
    if (r.status === 403) return '캘린더에 쓸 권한이 없습니다. 캘린더 공유에서 서비스 계정 이메일의 권한을 ‘일정 변경’으로 해 주세요.' + (m ? ` (${m})` : '');
    return `구글 캘린더 오류 ${r.status}${m ? ': ' + m : ''}`;
  };
  const eid = id => 'meta' + id; // 구글 일정 ID: a~v·0~9만 가능 → 'meta' + 16진수
  function event(x) {
    const end = M.endOf(x.date, x.time, x.dur);
    return { summary: M.title(x), description: x.kind === 'consult' ? '' : (x.memo || ''), colorId: x.kind === 'final' ? '11' : x.kind === 'exam' ? '6' : x.kind === 'consult' ? '3' : '9', // 직전보강=빨강, 시험대비=주황, 학습관리=파랑
      recurrence: x.repeat && x.until ? [`RRULE:FREQ=WEEKLY;UNTIL=${x.until.replace(/-/g, '')}T145959Z`] : [],
      start: { dateTime: `${x.date}T${x.time}:00+09:00`, timeZone: 'Asia/Seoul' },
      end: { dateTime: `${end.date}T${end.time}:00+09:00`, timeZone: 'Asia/Seoul' }, status: 'confirmed' };
  }
  async function upsert(x) {
    const ev = event(x);
    let r = await call('PUT', '/events/' + eid(x.id), ev);
    if (r.status === 404) { // 아직 없음 → 새로 만들기 (캘린더 자체가 없을 때도 404라 한 번 더 확인)
      r = await call('POST', '/events', { id: eid(x.id), ...ev });
      if (r.status === 409) r = await call('PUT', '/events/' + eid(x.id), ev);
    }
    if (!r.ok) throw new Error(why(r));
  }
  async function remove(id) {
    const r = await call('DELETE', '/events/' + eid(id));
    if (!r.ok && r.status !== 404 && r.status !== 410) throw new Error(why(r));
  }
  /* 연결 확인: 지난 날짜에 시험 일정을 넣었다가 바로 지움 */
  async function check() {
    const id = 'check' + crypto.randomBytes(6).toString('hex');
    await upsert({ id, kind: 'normal', name: '연결 확인(자동 삭제)', date: '2020-01-01', time: '09:00', dur: 10 });
    await remove(id);
  }
  return { upsert, remove, check, email: key.client_email, calendarId };
}

module.exports = { parseKey, create };

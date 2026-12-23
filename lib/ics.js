'use strict';
/* 보강 일정 → 캘린더 구독(ICS) 파일. 아이폰 캘린더·구글 캘린더가 이 주소를 주기적으로 읽어 갑니다. */
const M = require('../public/makeup.js');

const esc = v => String(v || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
/* 한 줄 75바이트 제한: 넘으면 다음 줄을 공백으로 시작해 이어 씀 (글자 중간에서 자르지 않음) */
function fold(line) {
  const out = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const local = (date, time) => date.replace(/-/g, '') + 'T' + time.replace(':', '') + '00';
const utc = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function build(items, calName) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//META Science Academy//META study//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + esc(calName), 'X-WR-TIMEZONE:Asia/Seoul', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M', 'X-PUBLISHED-TTL:PT15M',
    'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'TZNAME:KST', 'END:STANDARD', 'END:VTIMEZONE'];
  for (const x of items) {
    const end = M.endOf(x.date, x.time, x.dur);
    L.push('BEGIN:VEVENT', `UID:${x.id}@meta-study`, 'DTSTAMP:' + utc(x.updatedAt || Date.now()), 'LAST-MODIFIED:' + utc(x.updatedAt || Date.now()),
      'SEQUENCE:' + (x.seq || 0),
      'DTSTART;TZID=Asia/Seoul:' + local(x.date, x.time), 'DTEND;TZID=Asia/Seoul:' + local(end.date, end.time),
      'SUMMARY:' + esc(M.title(x)), 'CATEGORIES:' + esc(M.KIND[x.kind] || M.KIND.normal));
    if (x.repeat && x.until) L.push(`RRULE:FREQ=WEEKLY;UNTIL=${x.until.replace(/-/g, '')}T145959Z`); // 기간 끝 날 23:59 (한국 시간)
    if (x.memo && x.kind !== 'consult') L.push('DESCRIPTION:' + esc(x.memo)); // 상담 내용은 캘린더에 안 올림
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

module.exports = { build };

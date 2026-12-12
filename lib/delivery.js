'use strict';
/* 솔라피 발송 결과(그룹 안의 메시지들)를 한 줄 상태로 정리합니다.
   알림톡이 실패하고 문자로 대신 가면, 같은 그룹에 문자 메시지가 따로 생깁니다. */

const TEXT_TYPES = new Set(['SMS', 'LMS', 'MMS']);
const PENDING = new Set(['2000', '3000']);

/**
 * @param {Array<{type?:string,statusCode?:string,status?:string,reason?:string,statusMessage?:string}>} msgs
 * @param {{fallback?:boolean, ageMs?:number}} [opt]
 * @returns {{state:'kakao'|'sms'|'pending'|'failed'|'unknown', code?:string, reason?:string}}
 */
function classify(msgs, opt = {}) {
  const list = (msgs || []).filter(Boolean);
  if (!list.length) return { state: 'unknown' };
  const code = m => String(m.statusCode || '');
  const ata = list.filter(m => m.type === 'ATA');
  const txt = list.filter(m => TEXT_TYPES.has(m.type));

  if (ata.some(m => code(m) === '4000')) return { state: 'kakao', code: '4000' };
  if (txt.some(m => code(m) === '4000')) {
    const a = ata[0];
    return { state: 'sms', code: '4000', reason: a ? reasonOf(a) : undefined };
  }
  if (list.some(m => PENDING.has(code(m)) || !code(m))) return { state: 'pending' };
  // 알림톡만 실패했고 문자 대체가 켜져 있으면, 대체 문자가 아직 안 생겼을 수 있으니 잠시 기다립니다.
  if (!txt.length && opt.fallback && (opt.ageMs || 0) < 15 * 60e3) return { state: 'pending' };
  const last = txt[0] || ata[0] || list[0];
  return { state: 'failed', code: code(last), reason: reasonOf(last) };
}

function reasonOf(m) {
  return String(m.reason || m.statusMessage || m.status || '').slice(0, 200) || undefined;
}

module.exports = { classify };

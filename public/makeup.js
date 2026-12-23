/* 상담·보강 일정 한 줄 입력 해석 — "김민수 12/4 저녁 7시 보강", "다음주 목요일 오후 3시 반 이서연 시험대비", "김민수 어머니 내일 4시 전화 상담"
   화면(미리보기)과 서버(저장 전 확인)가 이 파일 하나를 함께 씁니다. */
(function (root) {
  const DOW = '일월화수목금토';
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const validYmd = (y, m, d) => { const t = new Date(y, m - 1, d); return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d ? t : null; };

  const NATIVE = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };
  const SINO = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
  /* 음성 입력이 숫자를 한글로 적어 줄 때: "일곱 시" → "7시", "삼십 분" → "30분" */
  function digits(s) {
    s = s.replace(/(열두|열한|다섯|여섯|일곱|여덟|아홉|한|두|세|네|열)\s*시(?!간|험)/g, (m, w) => NATIVE[w] + '시');
    s = s.replace(/(\d시)\s*([이삼사오]?십[일이삼사오육칠팔구]?|[일이삼사오육칠팔구])\s*분/g, (m, h, w) => {
      const t = w.indexOf('십'); let n;
      if (t < 0) n = SINO[w]; else n = (t === 0 ? 1 : SINO[w[0]]) * 10 + (w[t + 1] ? SINO[w[t + 1]] : 0);
      return h + n + '분';
    });
    return s;
  }

  const AMPM = '오전|오후|아침|낮|점심|저녁|밤|새벽';
  const TIME = `(?:(${AMPM})\\s*)?(?:(\\d{1,2})\\s*시\\s*(?:(반)|(\\d{1,2})\\s*분)?|(\\d{1,2})\\s*:\\s*(\\d{2}))`;
  function toTime(ap, h, half, min, h2, m2, prevAp) {
    let H = Number(h !== undefined ? h : h2), M = h !== undefined ? (half ? 30 : Number(min || 0)) : Number(m2);
    if (!(H >= 0 && H <= 24) || !(M >= 0 && M < 60)) return null;
    const a = ap || prevAp || '';
    let guessed = false;
    if (/오후|낮|점심|저녁|밤/.test(a)) { if (H < 12) H += 12; }
    else if (/오전|아침|새벽/.test(a)) { if (H === 12) H = 0; }
    else if (H >= 1 && H <= 9) { H += 12; guessed = true; } // 학원 일정: 표시 없는 1~9시는 오후로 봄
    if (H === 24) H = 0;
    return { h: H, m: M, guessed, ap: a };
  }

  function parse(text, nowIn) {
    const now = nowIn ? new Date(nowIn) : new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let s = ' ' + digits(String(text || '').replace(/[\u3000\s]+/g, ' ').replace(/：/g, ':').replace(/[～〜]/g, '~')) + ' ';
    const out = { date: '', time: '', dur: 120, name: '', kind: '', who: '', notes: [], dows: [] }; // 보강은 기본 2시간, 상담은 30분
    const cut = (re, fn) => { const m = re.exec(s); if (!m) return null; if (fn && fn(m) === false) return null; s = s.slice(0, m.index) + ' \u0001 ' + s.slice(m.index + m[0].length); return m; }; // 잘라낸 자리는 표시해 두어 앞뒤 글이 붙어 읽히지 않게

    /* 구분 */
    if (cut(/(?:학부모|어머니|어머님|아버지|아버님|부모님)?\s*(?:전화|방문|대면|카톡)?\s*상담/, m => { out.kind = 'consult'; const w = m[0].replace(/\s*상담$/, '').trim(); if (w) out.who = w; })) { /* 상담 */ }
    else if (cut(/시험\s*대비|내신\s*대비|직전\s*보강|직보|시험\s*보강/)) out.kind = 'exam';
    else if (cut(/평상시|평소|정규\s*보강|일반\s*보강/)) out.kind = 'normal';

    /* 걸리는 시간: "2시간", "1시간 30분", "1시간 반", "90분 동안" */
    let durSet = false;
    cut(/(\d+(?:\.\d+)?)\s*시간\s*(?:(반)|(\d{1,2})\s*분)?(?:\s*(?:동안|간))?/, m => { out.dur = Math.round(Number(m[1]) * 60 + (m[2] ? 30 : Number(m[3] || 0))); durSet = true; });
    if (!durSet) cut(/(\d{2,3})\s*분\s*(?:동안|간|짜리)/, m => { out.dur = Number(m[1]); durSet = true; });

    /* 날짜 */
    let date = null, hadYear = false;
    const setYmd = (y, m, d) => { const t = validYmd(y, m, d); if (!t) { out.notes.push('없는 날짜입니다.'); return; } date = t; };
    const md = (m, d) => {
      let t = validYmd(today.getFullYear(), m, d);
      if (!t) { out.notes.push('없는 날짜입니다.'); return; }
      if ((today - t) / 864e5 > 60) t = validYmd(today.getFullYear() + 1, m, d) || t; // 두 달 넘게 지난 날짜는 내년으로
      date = t;
    };
    const wd = ch => DOW.indexOf(ch);
    const monday = addDays(today, -((today.getDay() + 6) % 7));
    const inWeek = (weeks, ch) => addDays(monday, weeks * 7 + ((wd(ch) + 6) % 7));
    const WEEKN = { 이번: 0, 금: 0, 다음: 1, 담: 1, 내: 1, 차: 1, 다다음: 2, 다담: 2 };

    cut(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?/, m => { hadYear = true; return setYmd(+m[1], +m[2], +m[3]); })
      || cut(/(\d{1,2})\s*월\s*(\d{1,2})\s*일?/, m => md(+m[1], +m[2]))
      || cut(/(?<![\d:])(\d{1,2})\s*[/.]\s*(\d{1,2})(?![\d:시])/, m => md(+m[1], +m[2]))
      || cut(/(다다음|다담|이번|다음|담|금|내|차)\s*주\s*(?:([월화수목금토일])\s*(?:요일|욜))?/, m => { date = m[2] ? inWeek(WEEKN[m[1]], m[2]) : addDays(today, WEEKN[m[1]] * 7); })
      || cut(/(\d{1,2})\s*주\s*(?:일\s*)?(?:뒤|후)\s*(?:([월화수목금토일])\s*(?:요일|욜))?/, m => { date = m[2] ? inWeek(+m[1], m[2]) : addDays(today, +m[1] * 7); })
      || cut(/(\d{1,3})\s*일\s*(?:뒤|후)/, m => { date = addDays(today, +m[1]); })
      || cut(/오늘|금일/, () => { date = today; })
      || cut(/내일\s*모레|모레/, () => { date = addDays(today, 2); })
      || cut(/내일|명일/, () => { date = addDays(today, 1); })
      || cut(/글피/, () => { date = addDays(today, 3); });
    let bareDow = false;
    const badDate = out.notes.length > 0;
    /* 날짜 없이 요일만: "화요일", "화목요일", "화요일 목요일" → 가장 가까운 그 요일 (+ dows: 시험대비 기간에는 매주 반복에 씀) */
    const DOWS = /(?<![가-힣])((?:[월화수목금토일][\s,·/]*)+)(?:요일|욜)/;
    if (!date && !badDate) {
      const ds = [];
      while (cut(DOWS, m => { for (const ch of m[1]) if (wd(ch) >= 0 && !ds.includes(wd(ch))) ds.push(wd(ch)); })) { /* 여러 요일 */ }
      if (ds.length) { date = addDays(today, (ds[0] - today.getDay() + 7) % 7); bareDow = true; out.dows = ds; }
    }
    else cut(/\(\s*([월화수목금토일])\s*(?:요일|욜)?\s*\)|(?<![가-힣])([월화수목금토일])\s*(?:요일|욜)/, m => { m[1] = m[1] || m[2]; if (date && wd(m[1]) !== date.getDay()) out.notes.push(`${date.getMonth() + 1}월 ${date.getDate()}일은 ${DOW[date.getDay()]}요일입니다.`); });
    let bareDay = false;
    if (!date && !badDate) cut(/(?<![\d가-힣])(\d{1,2})\s*일(?![가-힣])/, m => {
      let t = validYmd(today.getFullYear(), today.getMonth() + 1, +m[1]);
      if (!t || t < today) { const n = new Date(today.getFullYear(), today.getMonth() + 1, 1); t = validYmd(n.getFullYear(), n.getMonth() + 1, +m[1]); }
      if (!t) { out.notes.push('없는 날짜입니다.'); return false; }
      date = t; bareDay = true;
    });

    /* 시간: "저녁 7시", "오후 3시 반", "19:30", "7시~9시", "7시부터 9시까지" */
    let t1 = null, t2 = null;
    const range = new RegExp(TIME + '\\s*(?:~|-|부터|에서)\\s*' + TIME + '\\s*(?:까지)?');
    if (!cut(range, m => { t1 = toTime(m[1], m[2], m[3], m[4], m[5], m[6]); t2 = t1 && toTime(m[7], m[8], m[9], m[10], m[11], m[12], t1.guessed ? '오후' : t1.ap); return !!(t1 && t2); })) {
      t1 = t2 = null;
      cut(new RegExp(TIME + '\\s*(?:에|부터)?(?![가-힣])'), m => { t1 = toTime(m[1], m[2], m[3], m[4], m[5], m[6]); return !!t1; })
        || cut(new RegExp(TIME), m => { t1 = toTime(m[1], m[2], m[3], m[4], m[5], m[6]); return !!t1; });
    }
    if (t1) {
      out.time = `${pad(t1.h)}:${pad(t1.m)}`;
      if (t1.guessed) out.notes.push('오전·오후 표시가 없어 오후로 넣었습니다.');
      if (t2 && !durSet) { const d = (t2.h * 60 + t2.m) - (t1.h * 60 + t1.m); if (d > 0) out.dur = d; }
    }
    if (date && bareDow && t1 && +date === +today && (t1.h * 60 + t1.m) < now.getHours() * 60 + now.getMinutes()) date = addDays(date, 7); // "목요일 3시"인데 오늘 그 시간이 이미 지났으면 다음 주
    if (date) {
      out.date = ymd(date);
      if (date < today && !hadYear) out.notes.push('이미 지난 날짜입니다.');
    }
    if (out.kind === 'consult' && !durSet && !(t2 && out.dur !== 120)) out.dur = 30; // 상담은 기본 30분
    out.dur = Math.max(10, Math.min(600, out.dur || 120));

    /* 남은 글 = 이름(제목) */
    out.name = s.replace(/[()[\]{}\u0001]/g, ' ').split(/\s+/).filter(Boolean)
      .filter(w => !/^(매주|마다|보강|보충|수업|일정|날|에|에서|으로|로|은|는|이|가|을|를|잡아줘|잡아|줘|주세요|추가|추가해|추가해줘|등록|등록해|등록해줘|넣어|넣어줘|기입|기입해|기입해줘|해줘|해|입니다|이요|요|있어|있음|있습니다|예정|,|\.)$/.test(w))
      .join(' ').replace(/(?:\s*(?:보강|보충))$/, '').concat(out.who ? ' ' + out.who : '').replace(/^[,.\s]+|[,.\s]+$/g, '').slice(0, 80);
    return out;
  }

  /* 화면·캘린더 표시용 */
  const KIND = { normal: '학습관리 보강', exam: '시험대비 보강', final: '직전보강', consult: '상담' };
  const TAG = { normal: '[보강]', exam: '[시험대비 보강]', final: '[직전보강]', consult: '[상담]' };
  function fmtTime(t) {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    return `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}:${pad(m)}`;
  }
  function fmtDay(d) {
    if (!d) return '';
    const p = d.split('-').map(Number);
    return `${p[1]}월 ${p[2]}일(${DOW[new Date(p[0], p[1] - 1, p[2]).getDay()]})`;
  }
  function endOf(date, time, dur) { // → {date, time}
    const p = date.split('-').map(Number), t = time.split(':').map(Number);
    const e = new Date(p[0], p[1] - 1, p[2], t[0], t[1] + (dur || 120));
    return { date: ymd(e), time: `${pad(e.getHours())}:${pad(e.getMinutes())}` };
  }
  const title = x => `${TAG[x.kind] || TAG.normal} ${x.name || ''}`.trim();
  /* 기준일(from) 이후 처음 오는 그 요일 */
  function firstDow(from, dow) { const p = from.split('-').map(Number), d = new Date(p[0], p[1] - 1, p[2]); return ymd(addDays(d, (dow - d.getDay() + 7) % 7)); }
  function shift(date, n) { const p = date.split('-').map(Number); return ymd(new Date(p[0], p[1] - 1, p[2] + n)); }
  const dowOf = date => { const p = date.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]).getDay(); };

  const api = { parse, KIND, TAG, DOW, fmtTime, fmtDay, endOf, title, ymd, firstDow, shift, dowOf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MetaMakeup = api;
})(typeof self !== 'undefined' ? self : this);

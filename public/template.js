/* 알림톡 템플릿 — 카카오에 심사 올린 문구와 글자 하나까지 같아야 합니다.
   서버(발송)와 화면(미리보기)이 이 파일 하나를 함께 씁니다.
   study_v1: 처음 승인된 학습 안내 (KA01TP261212…)
   study_v2: 담당 선생님·과제율·다음 과제를 나눈 학습 안내 (심사 후 '알림톡 설정'에 템플릿 ID 입력)
   exam_v1 : 시험대비 안내 (심사 후 '알림톡 설정'에 템플릿 ID 입력) */
(function (root) {
  const DOW = '일월화수목금토';
  const MAX = 1000; // 알림톡 본문 최대 글자 수
  const has = v => v !== null && v !== undefined && v !== '';
  const T = s => (s || '').trim();

  function fmtDate(s) {
    if (!s) return '';
    const p = String(s).split('-').map(Number);
    return `${p[1]}월 ${p[2]}일(${DOW[new Date(p[0], p[1] - 1, p[2]).getDay()]})`;
  }
  function dday(from, to) {
    if (!from || !to) return '';
    const a = from.split('-').map(Number), b = to.split('-').map(Number);
    const d = Math.round((new Date(b[0], b[1] - 1, b[2]) - new Date(a[0], a[1] - 1, a[2])) / 864e5);
    return d > 0 ? `D-${d}` : d === 0 ? 'D-DAY' : `D+${-d}`;
  }
  function scoreText(r) {
    if (!has(r.score)) return '';
    return `${r.testName ? r.testName + ' ' : ''}${r.score}${has(r.max) ? ' / ' + r.max : ''}점`;
  }
  function hwText(r) {
    if (r.hwRate === 'none') return '과제 없음';
    if (has(r.hwRate)) return `${r.hwRate}%`;
    return r.hw || ''; // 예전 기록(완료/일부 완료/미완료)
  }
  function examText(r, s) {
    const what = [s && s.school, T(r.examName), T(r.examSubject)].filter(Boolean).join(' ');
    const when = r.examDate ? `${fmtDate(r.examDate)} ${dday(r.date, r.examDate)}` : '';
    return [what, when].filter(Boolean).join(' · ');
  }
  const name = (r, s) => (s && s.name) || r.studentName || '';
  /* 여러 줄이면 '- ' 목록, 한 줄이면 그대로, 없으면 '-' */
  const listText = l => { l = l.filter(Boolean); return !l.length ? '-' : l.length === 1 ? l[0] : '\n' + l.map(x => '- ' + x).join('\n'); };
  /* 오늘 한 일: 적은 것만 모아서 (출결 이상 → 진도·학습 내용 → 테스트 → 교재 진행 → 지난 과제) */
  /* 과제 수행률에 따라 붙는 한마디 (템플릿은 그대로, '오늘 한 일' 안에 들어감) */
  const HW_SAY = {
    100: '완벽하게 잘했어요! 👏',
    80: '거의 다 해 왔어요. 조금만 더 힘내요! 👍',
    60: '절반 넘게 해 왔어요. 끝까지 마무리하도록 챙길게요.',
    40: '과제를 많이 못 해 왔어요. 다음엔 꼭 마무리하도록 지도할게요.',
    20: '과제 태도의 개선이 필요해요. 가정에서도 함께 챙겨 주세요.',
    0: '과제를 해 오지 않았어요. 가정에서도 꼭 함께 확인 부탁드려요.'
  };
  const hwSay = r => (has(r.hwRate) && r.hwRate !== 'none' && HW_SAY[r.hwRate] !== undefined ? HW_SAY[r.hwRate] : '');
  function todayDone(r) {
    const l = [];
    if (r.att && r.att !== '출석') l.push(r.att);
    if (r.mode === 'exam') {
      l.push([r.examSubject && `[${T(r.examSubject)}]`, T(r.body)].filter(Boolean).join(' ') || '');
      if (!T(r.body)) l.pop();
    } else {
      const unit = [r.subj, T(r.unit)].filter(Boolean).join(' ');
      if (unit) l.push(unit + ' 진도');
      if (T(r.body)) l.push(T(r.body));
    }
    if (scoreText(r)) l.push(scoreText(r));
    for (const b of booksOf(r)) l.push(`${b.name ? T(b.name) + ' ' : '교재 '}${b.pct}% 진행`);
    if (r.mode !== 'exam' && hwText(r)) { // 수행률 줄 아래에 한마디를 따로 한 줄로
      if (r.hwRate === 'none') l.push('지난 과제 없음');
      else { l.push(`지난 과제 ${hwText(r)}${hwSay(r) ? '' : ' 해 옴'}`); if (hwSay(r)) l.push(hwSay(r)); }
    }
    return listText(l);
  }
  const MOOD = { '매우 좋음': '😊 수업 내내 집중하고 적극적으로 참여했어요!', '좋음': '🙂 차분하게 수업에 잘 참여했어요.', '보통': '😐 무난하게 수업을 들었어요.', '노력 필요': '💪 집중이 조금 아쉬웠어요. 다음 시간에 더 챙길게요.', '산만함': '🌀 수업 중 주의가 자주 흩어졌어요. 집중할 수 있도록 계속 챙길게요.', '자세 불량': '🪑 수업 자세가 흐트러질 때가 있었어요. 바른 자세로 듣도록 지도하고 있어요.' };
  const moodText = r => MOOD[r.mood] || T(r.mood);
  /* 시험대비 교재: 여러 권 [{name, pct}] (예전 기록은 examBook/progress 한 권) */
  function booksOf(r) {
    if (Array.isArray(r.books)) return r.books.filter(b => b && has(b.pct));
    return has(r.progress) ? [{ name: T(r.examBook), pct: r.progress }] : [];
  }
  function booksText(r, multiline) {
    const l = booksOf(r).map(b => `${b.name ? T(b.name) + ' ' : ''}${b.pct}%`);
    if (!l.length) return '';
    return l.length > 1 && multiline ? '\n' + l.map(x => '- ' + x).join('\n') : l.join(' / ');
  }

  const TPL = {
    study_v1: {
      label: '학습 안내 (기존)',
      text: [
        '안녕하세요, #{학부모}. 메타과학학원입니다.',
        '#{이름} 학생의 #{날짜} 학습 내용을 안내드립니다.',
        '',
        '■ 출결: #{출결}',
        '■ 과목/진도: #{진도}',
        '■ 학습 내용: #{학습내용}',
        '■ 확인 테스트: #{테스트}',
        '■ 과제: #{과제}',
        '■ 수업 태도: #{태도}',
        '■ 선생님 코멘트: #{코멘트}',
        '',
        '본 메시지는 메타과학학원에 등록된 학생의 학부모님께 발송되는 학습 안내입니다.'
      ].join('\n'),
      fit: ['학습내용', '코멘트', '과제'],
      build(r, s) {
        const ht = hwText(r);
        const hw = [ht && (!has(r.hwRate) ? `지난 과제 ${ht}` : r.hwRate !== 'none' ? `과제 수행 ${ht}${hwSay(r) ? '\n' + hwSay(r) : ''}` : ht), r.next && `다음 과제: ${T(r.next)}`].filter(Boolean).join('\n');
        return {
          '학부모': '학부모님', '이름': name(r, s), '날짜': fmtDate(r.date),
          '출결': r.att || '-',
          '진도': [r.mode === 'exam' ? '시험대비' : r.subj, r.unit].filter(Boolean).join(' / ') || '-',
          '학습내용': [r.mode === 'exam' && booksText(r) && `시험대비 교재 진행: ${booksText(r)}`, T(r.body), r.mode === 'exam' && selfAttitude(r) && `학습 태도: ${selfAttitude(r)}`].filter(Boolean).join('\n') || '-',
          '테스트': scoreText(r) || '-', '과제': hw || '-', '태도': r.mood || '-', '코멘트': T(r.cmt) || '-'
        };
      }
    },
    study_v2: {
      label: '학습 안내 v2 (오늘 한 일·학습 태도)',
      text: [
        '안녕하세요, 학부모님. 메타과학학원입니다.',
        '#{이름} 학생의 #{날짜} 수업 내용을 안내드립니다.',
        '',
        '■ 담당 선생님: #{담당}',
        '■ 오늘 한 일: #{오늘}',
        '■ 학습 태도: #{학습태도}',
        '■ 다음 과제: #{다음과제}',
        '■ 선생님 한마디: #{코멘트}',
        '',
        '본 메시지는 메타과학학원에 등록된 학생의 학부모님께 발송되는 학습 안내입니다.'
      ].join('\n'),
      fit: ['오늘', '코멘트', '다음과제'],
      build(r, s) {
        return {
          '이름': name(r, s), '날짜': fmtDate(r.date), '담당': T(r.lead) || T(s.lead) || '-',
          '오늘': todayDone(r), '학습태도': moodText(r) || '-',
          '다음과제': T(r.next) || '-', '코멘트': T(r.cmt) || '-'
        };
      }
    },
    exam_v1: {
      label: '시험대비 안내',
      text: [
        '안녕하세요, 학부모님. 메타과학학원 시험대비반입니다.',
        '#{이름} 학생의 #{날짜} 시험대비 현황을 안내드립니다.',
        '',
        '■ 담당 선생님: #{담당}',
        '■ 오늘 한 일: #{오늘}',
        '■ 학습 태도: #{학습태도}',
        '■ 다음 과제: #{다음과제}',
        '■ 선생님 한마디: #{코멘트}',
        '',
        '본 메시지는 메타과학학원에 등록된 학생의 학부모님께 발송되는 시험대비 안내입니다.'
      ].join('\n'),
      fit: ['오늘', '코멘트', '학습태도', '다음과제'],
      build(r, s) {
        return {
          '이름': name(r, s), '날짜': fmtDate(r.date), '담당': T(r.lead) || T(s.lead) || '-',
          '오늘': todayDone(r), '학습태도': selfAttitude(r, true) || '-',
          '다음과제': T(r.next) || '-', '코멘트': T(r.cmt) || '-'
        };
      }
    }

  };

  /* 자습 관리: 클릭 한 번 = 확인 한 번 */
  const SELF = {
    great: { emoji: '😊', label: '집중 잘 함', btn: '집중\n잘 함', msg: '😊 집중해서 열심히 공부하고 있어요! ✏️' },
    ok: { emoji: '🙂', label: '보통', msg: '🙂 차분하게 자습하고 있어요.' },
    low: { emoji: '😐', label: '열심히 안 함', btn: '열심히\n안 함', msg: '😐 집중이 조금 흐트러졌어요. 다시 마음 잡도록 챙길게요 💪' },
    sleepy: { emoji: '😴', label: '많이 조는 중', btn: '많이\n조는 중', msg: '😴 졸음과 싸우는 중이에요… 깨워서 다시 시작했어요 ☕' },
    noisy: { emoji: '🤫', label: '떠들어서 주의', btn: '떠들어서\n주의', msg: '🤫 친구와 떠들어서 주의를 줬어요. 다시 조용히 집중하고 있어요.' }
  };
  const hm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function selfLines(r, multiline) {
    const l = (r.checks || []).filter(c => SELF[c.s]).map(c => `${hm(c.at)} ${SELF[c.s].msg}`);
    if (!l.length) return '';
    return l.length > 1 && multiline ? '\n' + l.map(x => '- ' + x).join('\n') : l.join(' / ');
  }
  /* 시험대비 기록 안의 자습 태도: 클릭 기록 + 특이사항 한 줄 */
  function selfAttitude(r, multiline) {
    const l = (r.checks || []).filter(c => SELF[c.s]).map(c => `${hm(c.at)} ${SELF[c.s].msg}`);
    if (T(r.selfNote)) l.push(`특이사항: ${T(r.selfNote)}`);
    if (!l.length) return '';
    return l.length > 1 && multiline ? '\n' + l.map(x => '- ' + x).join('\n') : l.join(' / ');
  }
  function selfTimeText(r) {
    const c = (r.checks || []).map(x => x.at).sort((a, b) => a - b);
    if (T(r.selfSlot)) return T(r.selfSlot);
    return c.length ? `추가 자습 (${hm(c[0])} 도착)` : (r.walkIn ? '추가 자습' : '');
  }
  TPL.self_v1 = {
    label: '자습 안내',
    text: [
      '안녕하세요, 학부모님. 메타과학학원입니다.',
      '#{이름} 학생의 #{날짜} 자습 태도를 안내드립니다.',
      '',
      '■ 자습 시간: #{자습시간}',
      '■ 자습 태도: #{자습태도}',
      '■ 특이사항: #{특이사항}',
      '',
      '본 메시지는 메타과학학원에 등록된 학생의 학부모님께 발송되는 자습 안내입니다.'
    ].join('\n'),
    fit: ['자습태도', '특이사항'],
    build(r, s) {
      return {
        '이름': name(r, s), '날짜': fmtDate(r.date), '자습시간': selfTimeText(r) || '-',
        '자습태도': selfLines(r, true) || '-', '특이사항': T(r.cmt) || '-'
      };
    }
  };
  /* 자습 시간 "월수금 18:00-22:00, 토 13:00~17:00" → [{days:'월수금', start:'18:00', end:'22:00'}] */
  function parseSelfTimes(str) {
    const out = [];
    for (const part of String(str || '').split(/[,，/\n]+/)) {
      const m = part.replace(/\s+/g, ' ').match(/([월화수목금토일매일평주말\s]+)\s*(\d{1,2})(?::(\d{2}))?\s*[-~]\s*(\d{1,2})(?::(\d{2}))?/);
      if (!m) continue;
      let days = m[1].replace(/\s/g, '').replace('매일', '월화수목금토일').replace('평일', '월화수목금').replace('주말', '토일');
      days = [...new Set(days.replace(/[^월화수목금토일]/g, ''))].join('');
      if (!days) continue;
      const p = (h, mm) => `${String(+h).padStart(2, '0')}:${mm || '00'}`;
      out.push({ days, start: p(m[2], m[3]), end: p(m[4], m[5]) });
    }
    return out;
  }
  /* 지금(또는 주어진 시각) 자습 시간인 칸: 시작 10분 전부터 끝까지 */
  function selfSlotNow(str, now) {
    const d = now ? new Date(now) : new Date(), dow = '일월화수목금토'[d.getDay()], min = d.getHours() * 60 + d.getMinutes();
    const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    return parseSelfTimes(str).find(x => x.days.includes(dow) && min >= toMin(x.start) - 10 && min <= toMin(x.end)) || null;
  }
  function selfSlotToday(str, now) {
    const d = now ? new Date(now) : new Date(), dow = '일월화수목금토'[d.getDay()];
    return parseSelfTimes(str).filter(x => x.days.includes(dow));
  }

  const tpl = key => TPL[key] || TPL.study_v1;
  const vars = (r, s, key) => tpl(key).build(r, s || {});
  const render = (v, key) => tpl(key).text.replace(/#\{(.+?)\}/g, (m, k) => (v[k] !== undefined ? v[k] : ''));
  // 1,000자를 넘으면 긴 칸부터 줄입니다.
  function fit(v, key) {
    v = Object.assign({}, v);
    for (const k of tpl(key).fit) {
      const over = render(v, key).length - MAX;
      if (over <= 0) break;
      const keep = Math.max(10, v[k].length - over - 1);
      if (keep < v[k].length) v[k] = v[k].slice(0, keep) + '…';
    }
    return v;
  }
  const message = (r, s, key) => render(fit(vars(r, s, key), key), key);

  /* 수업명에서 과목 뽑기 (예: '고2 물리학1 A반' → '물리학Ⅰ'), 없으면 수업명 그대로 */
  /* 교재형 수업(오투·하이탑)은 '오투3-1'처럼 붙여서 과목명으로 */
  const bookName = x => T(x).replace(/^(오투|하이탑)\s+(\d\s*-\s*\d)/, (m0, b, u) => b + u.replace(/\s/g, ''));
  /* 수업명 양식 '요일 시간 과목명/개강일' (예: '일 12:00 생명과학(내신)/0110') */
  function parseClass(name) {
    const n = T(String(name || ''));
    const m = n.match(/^([월화수목금토일]+)\s+(\d{1,2}:\d{2})\s+(.+?)\s*\/\s*(\d{3,4})$/);
    if (!m) return { day: '', time: '', subject: bookName(n), start: '' };
    const d = m[4].padStart(4, '0');
    return { day: m[1], time: m[2], subject: bookName(m[3]), start: `${+d.slice(0, 2)}/${+d.slice(2)}` };
  }
  const clsLabel = name => parseClass(name).subject;
  function subjectOf(cls) {
    cls = clsLabel(cls);
    const m = String(cls || '').match(/(통합\s*과학|물리학?|화학|생명\s*과학|생물|지구\s*과학|지학)\s*(Ⅱ|Ⅰ|II|I|2|1)?/);
    if (!m) return cls.replace(/\s*\((내신|선행)\)\s*$/, '');
    const base = { '통합과학': '통합과학', '물리': '물리학', '물리학': '물리학', '화학': '화학', '생명과학': '생명과학', '생물': '생명과학', '지구과학': '지구과학', '지학': '지구과학' }[m[1].replace(/\s/g, '')];
    const lv = m[2] ? ({ 'Ⅰ': 'Ⅰ', 'I': 'Ⅰ', '1': 'Ⅰ', 'Ⅱ': 'Ⅱ', 'II': 'Ⅱ', '2': 'Ⅱ' })[m[2]] : '';
    return base === '통합과학' ? base : base + lv;
  }
  /* 고2·고3인지 (학년 칸: '고2', '2', '고등 2학년' 등) */
  function isUpper(s) {
    const g = String((s && s.grade) || '').replace(/\s/g, ''), sc = String((s && s.school) || '');
    if (/중/.test(g)) return false;
    if (/고[23]|고등[23]/.test(g)) return true;
    return /^[23](학년)?$/.test(g) && /고(등학교)?$/.test(sc);
  }
  /* 수업명 정리: 괄호 안 쉼표 주변 공백 없애기 — '통과(물, 생)' → '통과(물,생)' */
  const normCls = x => T(String(x || '')).replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/\(([^)]*)\)/g, (m, i) => '(' + i.replace(/\s*[,，]\s*/g, ',') + ')');
  /* 수강 수업 나누기: 괄호 밖의 쉼표에서만 자름 ('통과(물,생)'은 한 수업) */
  function classesOf(s) {
    const src = String((s && s.cls) || ''), out = []; let cur = '', depth = 0;
    for (const ch of src) {
      if (ch === '(' || ch === '（') depth++;
      else if ((ch === ')' || ch === '）') && depth > 0) depth--;
      if ((ch === ',' || ch === '，') && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map(normCls).filter(Boolean);
  }

  const api = { HW_SAY, hwSay, SELF, selfLines, selfAttitude, selfTimeText, parseSelfTimes, selfSlotNow, selfSlotToday, parseClass, clsLabel, subjectOf, isUpper, classesOf, normCls, TPL, MAX, TEMPLATE: TPL.study_v1.text, fmtDate, dday, scoreText, hwText, examText, booksOf, booksText, vars, render, fit, message };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MetaTemplate = api;
})(typeof self !== 'undefined' ? self : this);

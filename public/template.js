/* 알림톡 템플릿 — 카카오에 심사 올린 문구와 글자 하나까지 같아야 합니다.
   서버(발송)와 화면(미리보기)이 이 파일 하나를 함께 씁니다. */
(function (root) {
  const TEMPLATE = [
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
  ].join('\n');

  const MAX = 1000; // 알림톡 본문 최대 글자 수
  const DOW = '일월화수목금토';

  function fmtDate(s) {
    if (!s) return '';
    const p = String(s).split('-').map(Number);
    return `${p[1]}월 ${p[2]}일(${DOW[new Date(p[0], p[1] - 1, p[2]).getDay()]})`;
  }
  const has = v => v !== null && v !== undefined && v !== '';
  function scoreText(r) {
    if (!has(r.score)) return '';
    return `${r.testName ? r.testName + ' ' : ''}${r.score}${has(r.max) ? ' / ' + r.max : ''}점`;
  }

  function vars(r, s) {
    s = s || {};
    const hw = [r.hw && `지난 과제 ${r.hw}`, r.next && `다음 과제: ${r.next}`].filter(Boolean).join('\n');
    return {
      '학부모': '학부모님',
      '이름': s.name || r.studentName || '',
      '날짜': fmtDate(r.date),
      '출결': r.att || '-',
      '진도': [r.subj, r.unit].filter(Boolean).join(' / ') || '-',
      '학습내용': [r.mode === 'exam' && r.examRange && `시험범위: ${r.examRange}`, r.mode === 'exam' && has(r.progress) && `범위 진도: ${r.progress}% 완료`, (r.body || '').trim()].filter(Boolean).join('\n') || '-',
      '테스트': scoreText(r) || '-',
      '과제': hw || '-',
      '태도': r.mood || '-',
      '코멘트': (r.cmt || '').trim() || '-'
    };
  }

  function render(v) {
    return TEMPLATE.replace(/#\{(.+?)\}/g, (m, k) => (v[k] !== undefined ? v[k] : ''));
  }

  // 1,000자를 넘으면 학습 내용 → 코멘트 순으로 줄입니다.
  function fit(v) {
    v = Object.assign({}, v);
    for (const k of ['학습내용', '코멘트', '과제']) {
      const over = render(v).length - MAX;
      if (over <= 0) break;
      const keep = Math.max(10, v[k].length - over - 1);
      if (keep < v[k].length) v[k] = v[k].slice(0, keep) + '…';
    }
    return v;
  }

  const api = { TEMPLATE, MAX, fmtDate, scoreText, vars, render, fit };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MetaTemplate = api;
})(typeof self !== 'undefined' ? self : this);

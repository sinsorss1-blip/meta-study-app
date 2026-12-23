'use strict';
/* node test/makeup.test.js — 보강 한 줄 입력 해석 확인 */
const assert = require('assert');
const { parse } = require('../public/makeup.js');

const NOW = new Date(2026, 11, 21, 10, 14); // 2026-12-21(월) 10:14
const cases = [
  ['ㅇㅇㅇ 12/4 저녁 7시 보강', { date: '2026-12-04', time: '19:00', name: 'ㅇㅇㅇ' }],
  ['김민수 12/24 저녁 7시 보강', { date: '2026-12-24', time: '19:00', name: '김민수' }],
  ['김민수 다음주 목요일 7시 보강', { date: '2026-12-31', time: '19:00', name: '김민수' }],
  ['다음 주 목요일 오후 3시 반 이서연 시험대비 보강', { date: '2026-12-31', time: '15:30', name: '이서연', kind: 'exam' }],
  ['이번주 토요일 14:00 박지호', { date: '2026-12-26', time: '14:00', name: '박지호' }],
  ['다다음주 월요일 오전 10시 최유진 보강', { date: '2027-01-04', time: '10:00', name: '최유진' }],
  ['내일 6시 정하늘 보강', { date: '2026-12-22', time: '18:00', name: '정하늘' }],
  ['모레 저녁 8시 30분 한지민', { date: '2026-12-23', time: '20:30', name: '한지민' }],
  ['오늘 9시 김민수', { date: '2026-12-21', time: '21:00', name: '김민수' }],
  ['1월 5일 오후 2시 강다은 보강', { date: '2027-01-05', time: '14:00', name: '강다은' }],
  ['1/5 5시 강다은', { date: '2027-01-05', time: '17:00', name: '강다은' }],
  ['2027.1.12 19:30 윤서 보강', { date: '2027-01-12', time: '19:30', name: '윤서' }],
  ['금요일 7시 김민수 보강', { date: '2026-12-25', time: '19:00', name: '김민수' }],
  ['월요일 9시 김민수', { date: '2026-12-21', time: '21:00', name: '김민수' }],          // 오늘(월) 밤 9시
  ['월요일 오전 9시 김민수', { date: '2026-12-28', time: '09:00', name: '김민수' }],      // 오늘 오전 9시는 지남 → 다음 주
  ['김민수 28일 7시', { date: '2026-12-28', time: '19:00', name: '김민수' }],
  ['김민수 3일 7시', { date: '2027-01-03', time: '19:00', name: '김민수' }],
  ['3일 뒤 4시 김민수', { date: '2026-12-24', time: '16:00', name: '김민수' }],
  ['2주 뒤 수요일 5시 김민수', { date: '2027-01-06', time: '17:00', name: '김민수' }],
  ['김민수 12/24 7시~9시 보강', { date: '2026-12-24', time: '19:00', dur: 120, name: '김민수' }],
  ['김민수 12/24 저녁 7시부터 8시 30분까지', { date: '2026-12-24', time: '19:00', dur: 90, name: '김민수' }],
  ['김민수 12/24 7시 2시간 보강', { date: '2026-12-24', time: '19:00', dur: 120, name: '김민수' }],
  ['김민수 12/24 7시 1시간 반', { date: '2026-12-24', time: '19:00', dur: 90, name: '김민수' }],
  ['김민수 12/24 1시 보강', { date: '2026-12-24', time: '13:00', dur: 120, name: '김민수' }], // 기본 2시간 (1시 → 3시)
  ['김민수 어머니 12/24 4시 전화 상담', { date: '2026-12-24', time: '16:00', dur: 30, name: '김민수 어머니 전화', kind: 'consult' }], // 상담은 기본 30분
  ['12/24 오후 3시 이서연 학생 상담', { date: '2026-12-24', time: '15:00', dur: 30, name: '이서연 학생', kind: 'consult' }],
  ['박지훈 학부모 방문 상담 12/26 7시 1시간', { date: '2026-12-26', time: '19:00', dur: 60, name: '박지훈 학부모 방문', kind: 'consult' }],
  ['김민수 12월 24일 일곱 시 삼십 분 보강', { date: '2026-12-24', time: '19:30', name: '김민수' }], // 음성
  ['김민수 다음 주 목요일 저녁 일곱 시 보강 잡아줘', { date: '2026-12-31', time: '19:00', name: '김민수' }],
  ['다음주 목요일 7시에 김민수 보강 추가해줘', { date: '2026-12-31', time: '19:00', name: '김민수' }],
  ['김민수 12/24(목) 7시 보강', { date: '2026-12-24', time: '19:00', name: '김민수' }],
  ['김민수 물리 12/24 낮 12시', { date: '2026-12-24', time: '12:00', name: '김민수 물리' }],
  ['김민수 12/24 밤 10시 평상시 보강', { date: '2026-12-24', time: '22:00', name: '김민수', kind: 'normal' }],
  ['이시우 12/24 7시', { date: '2026-12-24', time: '19:00', name: '이시우' }],
  ['김일 12/24 7시', { date: '2026-12-24', time: '19:00', name: '김일' }],
  ['금요일 오후 4시 금요일반 김민수', { date: '2026-12-25', time: '16:00' }],
  ['김민수 보강', { date: '', time: '', name: '김민수' }],
  ['김민수 12/24', { date: '2026-12-24', time: '', name: '김민수' }],
  ['김민수 2/30 7시', { date: '', time: '19:00', name: '김민수' }],
];
let fail = 0;
for (const [text, want] of cases) {
  const got = parse(text, NOW);
  for (const k of Object.keys(want)) {
    try { assert.strictEqual(got[k], want[k]); }
    catch (e) { fail++; console.error(`✗ "${text}" ${k}: ${JSON.stringify(got[k])} (기대 ${JSON.stringify(want[k])})`); }
  }
}
// 지난 날짜·오후 추정 안내
assert.ok(parse('ㅇㅇㅇ 12/4 저녁 7시 보강', NOW).notes.some(n => n.includes('지난')));
assert.ok(parse('김민수 12/24 7시', NOW).notes.some(n => n.includes('오후')));
assert.ok(!parse('김민수 12/24 저녁 7시', NOW).notes.length);
assert.ok(parse('김민수 12/24(금) 7시', NOW).notes.some(n => n.includes('목요일')));
// 요일만 적은 경우: dows (시험대비 기간 반복용)
assert.deepStrictEqual(parse('김민수 화요일 7시', NOW).dows, [2]);
assert.deepStrictEqual(parse('김민수 화목요일 7시', NOW).dows, [2, 4]);
assert.deepStrictEqual(parse('김민수 매주 화요일 목요일 7시', NOW).dows, [2, 4]);
assert.strictEqual(parse('김민수 매주 화요일 목요일 7시', NOW).name, '김민수');
assert.deepStrictEqual(parse('김민수 월,수,금요일 오후 4시', NOW).dows, [1, 3, 5]);
assert.deepStrictEqual(parse('김민수 다음주 목요일 7시', NOW).dows, []);
assert.deepStrictEqual(parse('김민수 12/24 7시', NOW).dows, []);
assert.strictEqual(parse('김민수 일요일 2시', NOW).date, '2026-12-27');
console.log(fail ? `${fail}건 실패` : `보강 입력 해석 ${cases.length}건 통과`);
process.exit(fail ? 1 : 0);

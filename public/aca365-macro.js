(()=>{ 'use strict';
const markup="<style>\n*{box-sizing:border-box} [hidden]{display:none!important}\nsection{width:min(386px,calc(100vw - 32px));font:14px/1.55 \"Malgun Gothic\",system-ui,sans-serif;color:#142541;background:white;border:1px solid #d8dfec;border-radius:17px;box-shadow:0 10px 48px #0c244334;overflow:hidden;letter-spacing:-.35px}\nheader,#line,.row{display:flex;align-items:center;gap:8px} header{padding:16px 19px;background:#0033a0;color:white}\nheader b{font:900 italic 18px Arial;letter-spacing:-.8px}header strong{font-size:16px;flex:1}header button{color:#fff;background:transparent;padding:3px;font-size:13px}\nmain{padding:18px;max-height:calc(100vh - 104px);overflow:auto}button,select{font:inherit;letter-spacing:inherit;border:0;cursor:pointer;color:#163367;background:#eff3fa;border-radius:8px;padding:9px 12px;font-weight:600}\nselect{padding:7px;font-size:13px;width:100%;background:white;border:1px solid #ccd6e7}button:disabled{cursor:default;opacity:.5}\nbutton:hover:enabled{filter:brightness(.94)} button:focus-visible,select:focus-visible{outline:3px solid #63aeed}\n#line{justify-content:space-between}#count{font-size:19px;font-weight:750;color:#0033a0;font-variant-numeric:tabular-nums}\n#bad{color:#985115}#empty,#status,#recent,label{color:#4d607d;font-size:13px}\n#status{margin:10px 0;min-height:40px;word-break:keep-all}\naside{height:6px;background:#e8eef7;overflow:hidden;border-radius:6px;margin-top:7px}#bar{height:100%;background:#1951c7;transition:width .15s}\n.row>*{flex:1}.row{margin:9px 0}#reset,#stop{flex:none}#start{background:#0033a0;color:white}#save{width:100%;color:#0033a0;background:#e7efff}#send{width:100%;color:#fff;background:#0033a0;margin-bottom:8px}label{display:flex;align-items:center;gap:5px}input{accent-color:#0033a0}\n#recent:not(:empty),#review{border-top:1px solid #e2e8f1;padding-top:10px;margin-top:12px;max-height:120px;overflow:auto;line-height:1.8;font-size:12px}#review{color:#a34708}\n#load{font-size:13px}#recent div{word-break:keep-all}#line span{font-size:12px}\n</style>\n<section><header><b>META</b><strong>수강명단</strong><button id=\"fold\">접기</button><button id=\"close\" aria-label=\"닫기\">✕</button></header>\n<main id=\"body\">\n<div id=\"line\"><b id=\"count\"></b><span id=\"empty\"></span><span id=\"bad\"></span></div>\n<aside><div id=\"bar\"></div></aside><div id=\"status\" role=\"status\">전체 재원생을 화면 순서대로 조회합니다.</div>\n<div class=\"row\"><button id=\"load\">명단 엑셀 선택 (선택 사항)</button><button id=\"reset\">초기화</button></div>\n<input type=\"file\" id=\"file\" accept=\".xlsx\" hidden>\n<select id=\"mode\" aria-label=\"저장할 수강 범위\"><option value=\"now\">수강 중</option><option value=\"both\">수강 중 + 수강 예정</option><option value=\"future\">수강 예정</option></select>\n<label style=\"margin:10px 0 4px\"><input type=\"checkbox\" id=\"excludeSpecial\" checked>수업명에 ‘특강’이 들어간 수업 제외</label>\n<label style=\"margin:4px 0 10px\"><input type=\"checkbox\" id=\"full\">요일과 시간이 포함된 원래 수업명 사용</label>\n<div class=\"row\"><button id=\"start\">조회 시작</button><button id=\"stop\">일시정지</button></div>\n<button id=\"send\">앱에 바로 반영</button><button id=\"save\">엑셀 저장</button><div id=\"review\" hidden></div><div id=\"recent\"></div>\n</main></section>\n";
const headers=['학생 이름','학교명','학년','수강과목','학부모 번호'];
const clean=v=>String(v??'').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/gu,' ').trim();
const compact=v=>clean(v).replace(/\s+/g,'');
const keyOf=row=>row.slice(0,3).map(compact).join('\x1f');
const unique=a=>[...new Set(a.filter(Boolean))];
const fail=m=>{throw new Error(m)};
function phones(str){
  const hits=String(str).match(/(?<!\d)01[016789][ .-]?\d{3,4}[ .-]?\d{4}(?!\d)/g)||[];
  return unique(hits.map(s=>s.replace(/\D/g,'').replace(/^(\d{3})(\d{3,4})(\d{4})$/,'$1-$2-$3')));
}
function guardians(tokens){
  let out=[],on=false;
  for(let x of tokens){
    x=clean(x);
    if(/^(?:학생|본인|비상|메모|주소|학원친구|메시지|학교명|학교 |최초|성별|생년|이메일|수신)/.test(x))on=false;
    if(/^(보호자|학부모)(?:\s*[12])?(?:\s|\(|$|휴대|연락|번호|:)/.test(x))on=true;
    if(on&&phones(x).length){out.push(...phones(x));on=false}
  }
  return unique(out);
}
function courseName(raw){
  let s=clean(raw).replace(/^(?:(?:월|화|수|목|금|토|일)(?:요일)?(?:\s*[,·/]\s*)?)+\s*(?=\d{1,2}:\d\d)/,'')
    .replace(/^\d{1,2}:\d\d(?:\s*[-~–]\s*\d{1,2}:\d\d)?\s*/,'')
    .replace(/\s*\/\s*\d{4,8}\s*$/,'').trim();
  const catalog=['화학반응의 세계','전자기와 양자','역학과 에너지','물질과 에너지','세포와 물질대사','생물의 유전','통합과학1','통합과학2','통합과학','생명과학','지구과학','물리학','화학'];
  const plain=compact(s);
  for(const c of catalog){
    if(plain.includes(compact(c))&&!/[+&,·]/.test(plain)&&!/화학반응의세계/.test(plain.replace(compact(c),''))){
      if(c==='화학'&&/화학반응/.test(plain))continue;
      if(!/^(?:완자|고[123]|고등|예비고[123]|특강|내신|선행|기본|심화|정규|겨울방학|겨울)*$/.test(plain.split(compact(c))[0]))continue;
      let tail=plain.split(compact(c))[1];
      if(tail&&!/^(?:\((?:내신|선행|개념|문풀|특강|심화|기본|정규|문제풀이|개념반|문풀반)\)|내신|선행|개념|문풀|특강|문제풀이|기본|심화|[12]분반|[AB]반|반)*$/.test(tail))continue;
      return c;
    }
  }
  return s||clean(raw);
}
function readCards(lines){
  const a=lines.map(clean).filter(Boolean);
  const indices=a.map((s,i)=>/^(수강중|수강예정|종료|수강종료)$/.test(compact(s))?i:-1).filter(i=>i>=0);
  if(!indices.length)fail('수강 상태를 읽지 못했습니다');
  const out=indices.map((idx,j)=>{
    const b=a.slice(idx+1,indices[j+1]??a.length),end=b.findIndex(s=>compact(s)==='수강기간');
    if(end<1||end>12)fail('수업명과 수강기간을 확인해 주세요');
    const raw=clean(b.slice(0,end).join(' '));
    return {state:compact(a[idx]),raw,name:courseName(raw)};
  });
  if(a.filter(x=>compact(x)==='수강기간').length!==out.length)fail('수강 상태가 불분명합니다');
  return out;
}
function subjectText(courses,mode,detail=false,excludeSpecial=false){
  const list=mode==='both'?['수강중','수강예정']:mode==='future'?['수강예정']:['수강중'];
  const selected=excludeSpecial?courses.filter(x=>!clean(x.raw).includes('특강')):courses;
  return unique(list.flatMap(st=>selected.filter(x=>x.state===st).map(x=>detail?x.raw:x.name))).join(', ');
}
function rosterRows(rows){
  const i=rows.findIndex(r=>r?.some(v=>['학생명','학생이름'].includes(compact(v)))&&r.some(v=>compact(v)==='학년'));
  if(i<0)fail('학생명과 학년이 있는 ACA365 명단을 선택해 주세요');
  const h=rows[i].map(compact),idx=[/^(학생명|학생이름)$/,/^학교(명)?$/,/^학년$/].map(re=>h.findIndex(x=>re.test(x)));
  const cols=h.map((v,j)=>/^(보호자|학부모).*(휴대폰|연락처|번호)/.test(v)?j:-1).filter(j=>j>=0);
  if(idx.includes(-1)||!cols.length)fail('학교명 또는 보호자 번호 열이 없습니다');
  const result=rows.slice(i+1).filter(r=>r&&clean(r[idx[0]])).map(r=>({who:idx.map(j=>clean(r[j])),phone:unique(cols.flatMap(j=>phones(r[j])))}));
  if(!result.length)fail('명단이 비어 있습니다');
  return result;
}
const enc=new TextEncoder(),dec=new TextDecoder();
async function unzipEntry(arr,path){
  const d=new DataView(arr.buffer,arr.byteOffset,arr.length),u32=i=>d.getUint32(i,true),u16=i=>d.getUint16(i,true);
  let i=arr.length-22;
  for(;i>=Math.max(0,arr.length-65557)&&u32(i)!==0x06054b50;i--){}
  if(i<0||u32(i)!==0x06054b50)fail('암호 없는 .xlsx 파일을 선택해 주세요');
  let p=u32(i+16);
  for(let a=0;a<u16(i+10);a++){
    if(u32(p)!==0x02014b50)fail('엑셀 구조를 확인해 주세요');
    const name=dec.decode(arr.slice(p+46,p+46+u16(p+28)));
    if(name===path){
      const off=u32(p+42),start=off+30+u16(off+26)+u16(off+28),method=u16(p+10);
      if(u32(p+24)>12582912||u16(p+8)&1||![0,8].includes(method))fail('명단의 크기 또는 압축 방식을 확인해 주세요');
      const data=arr.slice(start,start+u32(p+20));
      if(!method)return dec.decode(data);
      const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const text=new TextDecoder();let buf='',count=0;
      for(;;){const {done,value}=await reader.read();if(done)break;count+=value.length;if(count>12582912){await reader.cancel();fail('압축 크기 초과')}buf+=text.decode(value,{stream:true})}
      if(count!==u32(p+24))fail('엑셀 데이터가 손상되었습니다');
      return buf+text.decode();
    }
    p+=46+u16(p+28)+u16(p+30)+u16(p+32);
  }
  return '';
}
async function openRoster(file){
  if(file.size>10485760)fail('10 MB 이하의 ACA365 명단을 선택해 주세요');
  const buf=new Uint8Array(await file.arrayBuffer());
  const [sst,sheet]=await Promise.all(['xl/sharedStrings.xml','xl/worksheets/sheet1.xml'].map(p=>unzipEntry(buf,p)));
  function xml(s){if(!s||/<!DOCTYPE/i.test(s))fail('첫 시트를 확인해 주세요');const doc=new DOMParser().parseFromString(s,'application/xml');if(doc.querySelector('parsererror'))fail('엑셀을 해석할 수 없습니다');return doc}
  const tags=(root,tag)=>Array.from(root.getElementsByTagNameNS('*',tag));
  const rich=n=>tags(n,'t').map(t=>t.textContent).join('');
  const strings=sst?tags(xml(sst),'si').map(rich):[];
  return rosterRows(tags(xml(sheet),'row').map(r=>{
    const row=[];
    for(const c of tags(r,'c')){
      const col=c.getAttribute('r')?.match(/^[A-Z]+/)?.[0];if(!col||col.length>2)continue;
      const j=[...col].reduce((s,v)=>26*s+v.charCodeAt(0)-64,0)-1;
      const type=c.getAttribute('t'),v=tags(c,'v')[0]?.textContent||'';
      row[j]=type==='s'?strings[+v]:type==='inlineStr'?rich(c):v;
    }
    return row;
  }));
}

function bundle(parts){
  const local=[],central=[];
  const field=(bytes,pos,v,n=4)=>new DataView(bytes.buffer)['setUint'+(8*n)](pos,v,true);
  let offset=0,size=0;
  for(const [path,xml] of Object.entries(parts)){
    const file=enc.encode(path),data=enc.encode(xml);
    let crc=-1;
    for(const b of data){crc^=b;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
    const l=new Uint8Array(30),c=new Uint8Array(46);
    field(l,0,0x04034b50);field(l,4,20,2);field(l,12,33,2);field(l,14,~crc);
    field(l,18,data.length);field(l,22,data.length);field(l,26,file.length,2);
    field(c,0,0x02014b50);field(c,4,20,2);c.set(l.slice(4),6);field(c,42,offset);
    local.push(l,file,data);central.push(c,file);offset+=30+file.length+data.length;size+=46+file.length;
  }
  const end=new Uint8Array(22);field(end,0,0x06054b50);field(end,8,central.length/2,2);
  field(end,10,central.length/2,2);field(end,12,size);field(end,16,offset);
  return new Blob([...local,...central,end],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
function exportList(records){
  const esc=v=>String(v??'').replace(/[\0-\x08\x0B\x0C\x0E-\x1F]/g,'').replace(/_x([a-fA-F0-9]{4})_/g,'_x005F_x$1_').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const rows=[headers,...records],end='E'+rows.length;
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main',rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const links=a=>'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+a.map(([kind,path],i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+kind+'" Target="'+path+'"/>').join('')+'</Relationships>';
  const cols=[16,24,12,54,36];
  const content=rows.map((r,i)=>{
    const height=i?Math.max(19,...r.map((v,j)=>Math.ceil(String(v).replace(/[^\x00-\x7f]/g,'XX').length/(cols[j]-4))*18)):24;
    return '<row r="'+(i+1)+'" ht="'+Math.min(height,400)+'" customHeight="1">'+r.map((v,j)=>'<c r="'+('ABCDE'[j])+(i+1)+'" s="'+(i?1:2)+'" t="inlineStr"><is><t xml:space="preserve">'+esc(v)+'</t></is></c>').join('')+'</row>';
  }).join('');
  return bundle({
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels':links([['officeDocument','xl/workbook.xml']]),
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="학생별 수강과목" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':links([['worksheet','worksheets/sheet1.xml'],['styles','styles.xml']]),
    'xl/styles.xml':'<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="10"/><name val="맑은 고딕"/></font><font><b/><sz val="10"/><color rgb="FF0033A0"/><name val="맑은 고딕"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDF3FF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml':'<worksheet xmlns="'+ns+'"><dimension ref="A1:'+end+'"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+cols.map((w,j)=>'<col min="'+(j+1)+'" max="'+(j+1)+'" width="'+w+'" customWidth="1"/>').join('')+'</cols><sheetData>'+content+'</sheetData><autoFilter ref="A1:'+end+'"/></worksheet>'
  });
}

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const isShown=e=>!!(e&&e.isConnected&&e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden');
const view=()=>document.getElementById('root')||document.body;
const select=(selector,base=view())=>Array.from(base.querySelectorAll(selector)).filter(isShown);
function tokens(root){
  const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),out=[];
  while(w.nextNode()){
    const n=w.currentNode;
    if(!clean(n.nodeValue)||!isShown(n.parentElement)||n.parentElement.closest('script,style,template,svg,[aria-hidden=true],#meta-aca-panel'))continue;
    out.push({v:clean(n.nodeValue),el:n.parentElement});
  }
  return out;
}
const values=e=>tokens(e).map(t=>t.v);
const gradeRx=/^(?:초|중|고)(?:등학교|등)?\s*[1-6](?:학년)?$|^(?:재수|일반|기타|대학생|졸업|유아|미취학)$/;
function info(a){
  if(a.length===2){
    const m=a[1].match(/^(.+?)\s+((?:초|중|고)\s*[1-6])$/);
    if(m)a=[a[0],m[1],m[2]];
  }
  if(a.length===3&&gradeRx.test(a[2])&&a[0].length<35&&a[1].length<50&&!a[0].includes('검색'))return a;
}
function studentRows(root){
  const out=new Map();
  const texts=tokens(root);
  for(const t of texts){
    if(!gradeRx.test(t.v)&&!/\s[초중고]\s?[1-6]$/.test(t.v))continue;
    let e=t.el;
    while(e&&e!==root){
      const a=values(e);if(a.length>5)break;
      const who=info(a);
      if(who){
        const r=e.getBoundingClientRect();
        if(r.width>20&&r.height>8&&!e.closest('[role=tabpanel],button,form')){
          out.set(e,{el:e,who,k:keyOf(who)});break
        }
      }
      e=e.parentElement;
    }
  }
  return Array.from(out.values());
}
function findList(){
  const search=document.getElementById('searchForm_searchWord');
  if(!search)fail('학생정보 화면에서 학생 목록을 연 뒤 다시 시작해 주세요');
  let e=search.parentElement;
  while(e){
    const hits=studentRows(e);
    if(hits.length){
      let box=hits[0].el.parentElement;
      while(box&&box!==e){
        if(/auto|scroll|overlay/.test(getComputedStyle(box).overflowY)&&box.clientHeight>0)break;
        box=box.parentElement;
      }
      if(!box||box===e)box=hits[0].el.parentElement;
      const n=compact(e.innerText).match(/총([\d,]+)명/);
      if(!n)fail('왼쪽 학생 목록의 총 인원수를 확인해 주세요');
      const total=Number(n[1].replace(/,/g,''));
      if(!total||!compact(e.innerText).includes('재원생'))fail('학생 상태를 재원생으로 설정해 주세요');
      if(search.value.trim())fail('학생명 검색어를 지우고 전체 재원생 목록을 열어 주세요');
      if(!compact(e.innerText).includes('그룹선택')||!compact(e.innerText).includes('수업선택'))fail('그룹과 수업 선택 필터를 해제해 주세요');
      return {box,total};
    }
    e=e.parentElement;
  }
  fail('재원생 목록이 준비되지 않았습니다. 학생정보 화면에서 재원생을 조회해 주세요');
}
const getId=()=>new URL(location.href).searchParams.get('studentId');
const tabEl=kind=>select('[role="tab"][id$="-tab-'+kind+'"],[id$="-tab-'+kind+'"]').find(x=>compact(x.innerText)===(kind==='class'?'수강':'기본정보'));
const paneEl=kind=>select('[id$="-panel-'+kind+'"]').find(x=>x.getAttribute('aria-hidden')!=='true');
function verifyWho(who){
  const buttons=select('button,[role=button]').filter(b=>compact(b.innerText).startsWith('재원생'));
  for(const b of buttons){
    for(let n=b.parentElement;n&&n!==view();n=n.parentElement){
      let a=values(n).map(compact);
      if(a.length>36)break;
      if(who.every(v=>a.includes(compact(v)))||compact(n.innerText).includes(compact(who[0]+'재원생'+who[1]+who[2])))return true;
    }
  }
  return false;
}
function guard(){
  if(location.origin!=='https://aca365.co.kr'||location.pathname.replace(/\/+$/,'')!=='/student'||!document.getElementById('searchForm_searchWord'))fail('학생정보 화면이 바뀌었습니다. 로그인과 학생 목록을 확인해 주세요');
  if(!compact(view().innerText).includes('메타과학학원'))fail('메타과학학원 계정인지 확인해 주세요');
}
async function until(test,msg,ms=6300){
  const end=Date.now()+ms;
  do{if(cancelled)fail('일시정지');const v=test();if(v)return v;await wait(140)}while(Date.now()<end);
  fail(msg);
}
function assertStudent(who,id){
  guard();
  if(!id||id!==getId()||!verifyWho(who))fail('학생 정보가 바뀌어 기록을 보류했습니다');
}
async function panelData(kind,who,id){
  assertStudent(who,id);
  const tab=tabEl(kind);
  if(!tab)fail('수강 또는 기본정보 탭을 찾지 못했습니다');
  if(!paneEl(kind)||tab.getAttribute('aria-selected')==='false')tab.click();
  await wait(320);
  let last=null;
  return until(()=>{
    const p=paneEl(kind);
    if(!p||p.querySelector('[aria-busy=true],.ant-spin-spinning'))return;
    const a=values(p),fingerprint=JSON.stringify(a);
    if(!a.length||last!==fingerprint){last=fingerprint;return}
    if(kind==='class'&&!a.some(s=>compact(s)==='수강기간'))return;
    if(kind==='basic'&&!a.some(s=>/보호자|학생 휴대폰번호/.test(s)))return;
    assertStudent(who,id);return {p,a};
  },kind==='class'?'수강 내역을 확인하지 못했습니다':'보호자 정보를 확인하지 못했습니다');
}
async function collectOne(row,match){
  guard();
  if(!row.el.isConnected||keyOf(values(row.el))!==row.k&&keyOf(info(values(row.el))||[])!==row.k)fail('목록 순서가 바뀌었습니다');
  const originalId=getId(),wasSelected=verifyWho(row.who);
  const label=tokens(row.el).find(t=>clean(t.v)===row.who[0])?.el;
  if(!label||label.closest('button,a,input,[role=button]')?.matches('button,input'))fail('학생 이름을 선택할 수 없습니다');
  label.click();
  const id=await until(()=>getId()&&(wasSelected||getId()!==originalId)&&verifyWho(row.who)&&tabEl('class')&&getId(),'학생명·학교·학년이 상세 정보와 일치하지 않습니다');
  await wait(280);
  let page=await panelData('class',row.who,id);
  const courses=readCards(page.a);
  const pages=unique(select('button,[role=button]',page.p).map(b=>clean(b.innerText)).filter(s=>/^\d+$/.test(s)).map(Number)).sort((a,b)=>a-b);
  for(const n of pages.filter(n=>n>1)){
    assertStudent(row.who,id);
    const next=select('button,[role=button]',page.p).find(b=>clean(b.innerText)===String(n));
    if(!next)fail('수강 내역 다음 페이지를 확인해 주세요');
    const old=JSON.stringify(page.a);next.click();
    await until(()=>paneEl('class')&&JSON.stringify(values(paneEl('class')))!==old,'다음 페이지가 열리지 않았습니다');
    page=await panelData('class',row.who,id);
    if(JSON.stringify(page.a)===old)fail('수강 내역을 다시 확인해 주세요');
    courses.push(...readCards(page.a));
  }
  if(pages.length>1&&select('button',page.p).some(b=>/^\d+$/.test(clean(b.innerText))&&+clean(b.innerText)>pages.at(-1)))fail('수강 내역 페이지를 모두 확인하지 못했습니다');
  const basic=await panelData('basic',row.who,id);
  const phone=guardians(basic.a);
  assertStudent(row.who,id);
  if(match&&phone.length&&match.phone.length&&!phone.some(x=>match.phone.includes(x)))fail('보호자 번호가 명단과 다릅니다');
  return {who:row.who,id,courses,phone:phone.length?phone:match?.phone||[],notice:!phone.length?(match?.phone?.length?'명단 번호 사용':'보호자 번호 없음'):match&&match.phone.length&&[...match.phone].sort().join()!==[...phone].sort().join()?'보호자 번호 변경 확인':''};
}

if(location.origin!=='https://aca365.co.kr'||location.pathname.replace(/\/+$/,'')!=='/student'){
  if(confirm('메타 수강명단은 ACA365 학생정보에서 실행됩니다. 학생정보를 연 다음 다시 실행해 주세요.'))window.open('https://aca365.co.kr/student','_blank','noopener');
  return;
}
if(document.getElementById('meta-aca-panel'))return;
const host=document.createElement('div');host.id='meta-aca-panel';
host.style.cssText='position:fixed;right:16px;bottom:16px;z-index:2147483646;display:block;max-width:calc(100vw - 32px);';
const ui=host.attachShadow({mode:'closed'});
ui.innerHTML=markup;
document.body.appendChild(host);
const $=id=>ui.getElementById(id);
let cancelled=false,running=false,roster=null,expected=0,ended=false;
const results=new Map(),issues=new Map(),visited=new Map();
const status=s=>$('status').textContent=s;
const selectedSubjects=entry=>subjectText(entry.courses,$('mode').value,$('full').checked,$('excludeSpecial').checked);
function present(){
  const rows=roster||Array.from(visited.values());
  return rows.map(r=>{
    const k=keyOf(r.who),entry=results.get(k);
    const why=issues.get(k)||entry?.notice||(!entry?'미조회':'');
    const sub=entry?selectedSubjects(entry):'';
    return {values:[...r.who,sub,entry?.phone.join(', ')||''],why,entry};
  });
}
function render(){
  const all=present(),warnings=all.filter(x=>x.why&&x.why!=='미조회');
  $('count').textContent=results.size+' / '+(expected||'–')+'명';
  $('bar').style.width=Math.min(100,results.size/Math.max(1,expected)*100)+'%';
  $('bad').textContent='확인 필요 '+warnings.length+'명';
  $('empty').textContent='선택 과목 없음 '+all.filter(x=>x.entry&&!x.values[3]).length+'명';
  $('save').disabled=!results.size||running;
  $('send').disabled=!results.size||running;
  $('save').textContent=expected===results.size&&!warnings.length?'엑셀 저장':'중간 결과 저장';
  $('reset').disabled=running||(!visited.size&&!roster);
  $('load').disabled=running||!!visited.size;
  $('start').disabled=running;
  $('start').textContent=visited.size?'이어서 조회':'조회 시작';
  $('stop').disabled=!running;
  $('review').replaceChildren();
  for(const item of warnings){
    const div=document.createElement('div');div.textContent=item.values.slice(0,3).join(' ')+' · '+item.why;$('review').append(div);
  }
  $('review').hidden=!warnings.length;
  const recent=Array.from(results.values()).slice(-3).reverse();
  $('recent').replaceChildren();
  for(const r of recent){
    const d=document.createElement('div');d.textContent=r.who.join(' ')+'  /  '+(selectedSubjects(r)||'선택 과목 없음');$('recent').append(d)
  }
}
function clear(){
  if(visited.size&&!confirm('지금까지 조회한 명단을 지울까요? 저장한 엑셀은 그대로 남습니다.'))return;
  results.clear();issues.clear();visited.clear();expected=0;roster=null;ended=false;
  $('file').value='';$('load').textContent='명단 엑셀 선택 (선택 사항)';status('전체 재원생을 화면 순서대로 조회합니다.');render();
}
$('load').onclick=()=>$('file').click();
$('file').onchange=async e=>{
  const file=e.target.files[0];if(!file||running||visited.size)return;
  $('start').disabled=true;
  try{
    const rows=await openRoster(file);
    if(new Set(rows.map(r=>keyOf(r.who))).size!==rows.length)fail('이름·학교·학년이 모두 같은 행이 있습니다. 중복을 확인해 주세요');
    roster=rows;expected=rows.length;
    $('load').textContent='선택 명단 '+rows.length+'명 · 파일 변경';
    status('명단의 학생만 조회하고 원래 순서대로 저장합니다.');
  }catch(err){status(err.message);$('file').value=''}
  render();
};
$('reset').onclick=clear;
$('stop').onclick=()=>{cancelled=true;status('조회 중인 학생에서 멈춥니다.')};
$('fold').onclick=()=>{$('body').hidden=!$('body').hidden;$('fold').textContent=$('body').hidden?'펼치기':'접기'};
$('close').onclick=()=>{
  if(running){status('일시정지 후 닫아 주세요.');return}
  if(!results.size||confirm('창을 닫으면 저장하지 않은 조회 결과가 지워집니다. 닫을까요?'))host.remove();
};
$('mode').onchange=$('full').onchange=$('excludeSpecial').onchange=render;
$('save').onclick=()=>{
  if(!results.size||running)return;
  const rows=present(),partial=expected!==results.size||rows.some(r=>r.why);
  if(partial&&!confirm('확인이 필요한 항목이 있습니다. 미조회 학생의 수강과목과 번호는 빈칸으로 저장합니다. 계속할까요?'))return;
  const stamp=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}).replace(/-/g,'');
  const a=document.createElement('a');a.href=URL.createObjectURL(exportList(rows.map(r=>r.values)));
  a.download='META_수강명단_'+$('mode').selectedOptions[0].textContent.replace(/\W+/gu,x=>x.replace(/[\s+·]/g,''))+'_'+stamp+(partial?'_확인필요':'')+'.xlsx';
  if($('excludeSpecial').checked)a.download=a.download.replace('.xlsx','_특강제외.xlsx');
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
};
/* 엑셀을 거치지 않고 META 시험공부 앱으로 바로 보내기: 앱 창을 열어 명단을 넘기면, 앱에서 바뀌는 내용을 확인하고 반영 */
const APP='__APP__';
$('send').onclick=()=>{
  if(!results.size||running)return;
  const rows=present(),partial=expected!==results.size||rows.some(r=>r.why&&r.why!=='보호자 번호 없음');
  if(partial&&!confirm('아직 조회하지 못했거나 확인이 필요한 학생이 있습니다. 조회된 학생만 앱으로 보냅니다. 계속할까요?'))return;
  const mode=$('mode').value,noSpecial=$('excludeSpecial').checked;
  const data=rows.filter(r=>r.entry).map(r=>({name:r.values[0],school:r.values[1],grade:r.values[2],cls:subjectText(r.entry.courses,mode,true,noSpecial),phone:r.entry.phone.join(', ')}));
  /* 명단은 주소의 # 뒤에 실어 보냄: 서버로는 전송되지 않고, 앱이 읽자마자 주소에서 지움 */
  const bytes=new TextEncoder().encode(JSON.stringify({rows:data,total:expected,complete:!partial,mode,noSpecial}));
  let bin='';for(let i=0;i<bytes.length;i+=8192)bin+=String.fromCharCode(...bytes.subarray(i,i+8192));
  const w=window.open(APP+'/#aca='+btoa(bin),'_blank');
  status(w?'앱 창을 열어 '+data.length+'명을 보냈습니다. 앱 창에서 바뀌는 내용을 확인하고 반영하세요.':'앱 창이 열리지 않았습니다. 주소창 오른쪽의 팝업 차단을 풀고 다시 눌러 주세요.');
};
async function run(){
  if(running)return;
  running=true;cancelled=false;ended=false;render();
  try{
    guard();const first=findList();
    expected=roster?.length||first.total;
    const wanted=roster?new Map(roster.map(r=>[keyOf(r.who),r])):null;
    const attempted=new Set(),seen=new Set(),byId=new Map([...results].map(([k,v])=>[v.id,k]));
    let box=first.box;box.scrollTop=0;await wait(420);
    let bottom=0,failed=0,oldSize=0;
    while(!cancelled){
      guard();
      if(!box.isConnected)box=findList().box;
      const groups=studentRows(box);
      if(!groups.length)fail('학생 목록을 다시 열고 이어서 조회해 주세요');
      const count=new Map();for(const r of groups)count.set(r.k,(count.get(r.k)||0)+1);
      const scope=box.getBoundingClientRect();
      let next;
      for(const r of groups){
        const rect=r.el.getBoundingClientRect();
        if(rect.bottom<=scope.top||rect.top>=scope.bottom)continue;
        seen.add(r.k);
        if(wanted&&!wanted.has(r.k))continue;
        if(!visited.has(r.k))visited.set(r.k,{who:r.who});
        if(count.get(r.k)>1){issues.set(r.k,'이름·학교·학년 중복');results.delete(r.k);continue}
        if(!next&&!attempted.has(r.k)&&!results.has(r.k))next=r;
      }
      if(next){
        attempted.add(next.k);status(next.who.join(' ')+' 조회 중');render();
        let error;
        for(let trial=0;trial<2&&!cancelled;trial++){
          try{
            const item=studentRows(box).find(r=>r.k===next.k);
            if(!item)fail('학생 목록이 바뀌었습니다');
            const record=await collectOne(item,wanted?.get(item.k));
            if(byId.has(record.id)&&byId.get(record.id)!==next.k)fail('다른 학생과 식별번호가 중복됩니다');
            byId.set(record.id,next.k);results.set(next.k,record);issues.delete(next.k);failed=0;error=null;break;
          }catch(e){error=e;if(!cancelled)await wait(420)}
        }
        if(cancelled)break;
        if(error){issues.set(next.k,error.message);failed++}
        render();
        if(failed>=3)fail('연속 3명 조회에 실패했습니다. 로그인과 학생 화면을 확인한 뒤 이어서 조회해 주세요');
        if(results.size===expected&&wanted)break;
        await wait(180);continue;
      }
      if(seen.size>=first.total)break;
      const before=box.scrollTop;
      box.scrollTop+=Math.max(30,Math.floor(box.clientHeight*.68));
      await wait(460);
      if(Math.abs(before-box.scrollTop)<1&&oldSize===seen.size)bottom++;else bottom=0;
      oldSize=seen.size;
      if(bottom>=5)break;
    }
    if(cancelled){status('일시정지했습니다. 이어서 조회할 수 있습니다.');return}
    if(roster)for(const r of roster)if(!results.has(keyOf(r.who))&&!seen.has(keyOf(r.who)))issues.set(keyOf(r.who),'현재 재원생 목록에서 못 찾음');
    ended=true;
    if(results.size===expected)status('조회 완료 · 저장할 수강 범위를 선택해 주세요.');
    else status('미확인 '+Math.max(0,expected-results.size)+'명 · 이어서 조회로 다시 시도할 수 있습니다.');
  }catch(err){status(cancelled?'일시정지했습니다. 이어서 조회할 수 있습니다.':err.message)}
  finally{running=false;render()}
}
$('start').onclick=run;
render();

})();
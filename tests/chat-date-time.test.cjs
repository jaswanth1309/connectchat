const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('public/chat.js','utf8');
function make(){
  const pills=[];
  const ctx=vm.createContext({
    Date,Intl,thread:{querySelectorAll:()=>pills},
    document:{createElement:()=>({dataset:{},firstChild:null,textContent:'',append(x){this.firstChild=x}})}
  });
  vm.runInContext(source.slice(source.indexOf('const clockFormat='),source.indexOf('/* Display names')),ctx);
  vm.runInContext(source.slice(source.indexOf('function formatLastSeen('),source.indexOf('function presenceFor(')),ctx);
  vm.runInContext(source.slice(source.indexOf('function setDateSeparator('),source.indexOf('function renderMessages(')),ctx);
  return {ctx,pills};
}
const d=(year,month,day,hour=0,min=0)=>new Date(year,month-1,day,hour,min);
test('clock is always 12-hour AM/PM, even for midnight/noon and evening',()=>{
  const {ctx}=make();
  for(const [hour,min,expected] of [[0,0,'12:00 AM'],[9,5,'9:05 AM'],[12,0,'12:00 PM'],[18,24,'6:24 PM'],[23,59,'11:59 PM']]){
    assert.equal(ctx.fmtTime(d(2026,12,31,hour,min).toISOString()),expected);
  }
  assert.equal(ctx.fmtTime('invalid'),'');
});
test('dates use local day boundaries and full older date across a year boundary',()=>{
  const {ctx}=make(),today=d(2027,1,1,9);
  assert.equal(ctx.fmtDay(d(2027,1,1,0,1).toISOString(),today),'Today');
  assert.equal(ctx.fmtDay(d(2026,12,31,23,59).toISOString(),today),'Yesterday');
  assert.equal(ctx.fmtDay(d(2026,12,30,12).toISOString(),today),'30 Dec 2026');
});
test('existing date pills refresh to Yesterday and full dates at midnight',()=>{
  const {ctx,pills}=make();
  const today=d(2026,12,31,23,59),tomorrow=d(2027,1,1,0,1);
  ctx.refreshDateSeparators(today);
  for(const day of [d(2026,12,30,8),d(2026,12,31,8)]){
    const sep=ctx.newDateSeparator();ctx.setDateSeparator(sep,day.toISOString(),today);pills.push(sep);
  }
  assert.deepEqual(pills.map(p=>p.firstChild.textContent),['Yesterday','Today']);
  ctx.refreshDateSeparators(tomorrow);
  assert.deepEqual(pills.map(p=>p.firstChild.textContent),['30 Dec 2026','Yesterday']);
  assert.equal(pills.length,2);
});
test('last seen uses the same AM/PM preference and preserves privacy handling',()=>{
  const {ctx}=make(),now=d(2026,12,31,20);
  assert.equal(ctx.formatLastSeen(d(2026,12,31,18,24).toISOString(),now),'Last seen today at 6:24 PM');
  assert.equal(ctx.formatLastSeen(null,now),'');
});

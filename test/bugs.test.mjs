import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { bugs } from '../bugs.mjs';
import { openStore, hash } from '../store.mjs';
import { execute, parseCommand } from '../meego.mjs';
import { parse, collect, Meego } from '../api.mjs';

const question='请问点击保存后出现了什么提示？';
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'meego-cli-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const ticket={id:1,app:'采购',eligible:true,reporter:'submitter',info:{标题:'保存异常'},status:'新建',cycle:0,comments:[]};
  function add(author,text,parent) {
    const id=String(9000000000000000001n+BigInt(ticket.comments.length));
    ticket.comments.push({author,text,id,parent,at:Date.now()});
    return id;
  }
  const api={me:'mine',list:async()=>[ticket],application:r=>r.app,eligible:r=>r.eligible,
    detail:async()=>structuredClone(ticket),get:async id=>id===1?structuredClone(ticket):null,
    post:async(id,text)=>add('mine',text),comments:async()=>ticket.comments};
  let time=Date.now();
  const make=()=>bugs(api,openStore(dir,'demo','mine'),()=>time);
  const client=make();
  const exec=(...args)=>execute(parseCommand(['bug',...args]),client);
  const comment=()=>exec('comment','1','--content',question);
  return {dir,api,ticket,add,make,client,exec,comment,expire:()=>{time+=3600001;}};
}

test('默认只查本人未解决，支持应用、ID 交集和显式历史查询',async t=>{
  const {ticket,exec}=fixture(t);
  assert.equal((await exec('list','--app','采购','--ids','1,1,2','--unresolved','--mine')).length,1);
  assert.deepEqual(await exec('list','--app','销售'),[]);
  assert.deepEqual(await exec('list','--ids','2'),[]);
  ticket.eligible=false;
  assert.deepEqual(await exec('list'),[]);
  assert.equal((await exec('list','--all'))[0].phase,'skipped');
  await assert.rejects(exec('claim','1'),/超出/);
});
test('身份、状态、冻结和大整数评论 ID 处理',async()=>{
  const api=new Meego({MEEGO_USER_KEY:'me',MEEGO_PLUGIN_ID:'a',MEEGO_PLUGIN_SECRET:'b',MEEGO_PROJECT_KEY:'p'});
  api.slug='demo';
  const row={project_key:'p',simple_name:'demo',work_item_type_key:'issue',fields:[{field_key:'field_b16c4b',field_value:'me'}]};
  for(const key of ['OPEN','REOPENED','IN PROGRESS','RESOLVED','CLOSED','gIvH4BDEU','other']) {
    row.work_item_status={state_key:key};
    assert.equal(api.eligible(row),['OPEN','REOPENED','IN PROGRESS'].includes(key));
  }
  row.work_item_status={state_key:'OPEN'};
  row.fields.push({field_key:'is_frozen',field_value:true});
  assert.equal(api.eligible(row),false);
  row.fields=[{field_key:'issue_operator',field_value:['me']}];
  assert.equal(api.eligible(row),false);
  const a=parse('[{"id":9000000000000000001},{"id":9000000000000000002}]');
  const pages=async page=>({pagination:{page_num:page,total:2},data:[a[page-1]]});
  assert.equal((await collect(pages))[1].id,'9000000000000000002');
  await assert.rejects(collect(async page=>({...await pages(page),data:[a[0]]})),/重复/);
});
test('错误 ID、未知参数、误拼与冲突范围不会放宽查询',()=>{
  for (const args of [['get','../x'],['list','--ids','1,'],['list','--ids','1','--ids','2'],['list','--id','2'],['list','--unresolved','--all'],['done','2'],['list','--app',' '],['get','9007199254740993']])
    assert.throws(()=>parseCommand(['bug',...args]));
});
test('认领、续期、完成均须校验凭证，不调用远端修改状态，重开后可再次处理',async t=>{
  const {exec,expire,ticket,dir}=fixture(t);
  const claim=await exec('claim','1');
  const disk=readFileSync(join(dir,hash(['demo','mine']),'1.json'),'utf8');
  assert.ok(!disk.includes(claim.token) && !disk.includes('保存异常'));
  await assert.rejects(exec('renew','1','--token','other'));
  await assert.rejects(exec('done','1','--token','other'));
  await exec('renew','1','--token',claim.token);
  await exec('done','1','--token',claim.token);
  expire();
  assert.equal((await exec('get','1')).phase,'done');
  await assert.rejects(exec('claim','1'));
  ticket.cycle=1;
  assert.equal((await exec('get','1')).phase,'ready');
  assert.deepEqual(ticket.comments,[]);
});
test('并发认领互斥，过期凭证不能覆盖新会话',async t=>{
  const {exec,expire,comment}=fixture(t);
  const results=await Promise.allSettled([exec('claim','1'),exec('claim','1')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const first=results.find(r=>r.status==='fulfilled').value;
  await assert.rejects(comment());
  expire();
  const next=await exec('claim','1');
  await assert.rejects(exec('release','1','--token',first.token));
  await exec('release','1','--token',next.token);
  assert.equal((await exec('get','1')).phase,'ready');
});
test('不同进程只有一个认领成功，遗留进程锁可自动回收',async t=>{
  const {dir}=fixture(t);
  const script=`import {openStore} from '${new URL('../store.mjs',import.meta.url)}';
    import {bugs} from '${new URL('../bugs.mjs',import.meta.url)}';
    const store=openStore(process.argv[1],'space','me');
    if(process.argv[2]==='die') await store.update(1,()=>process.exit(7));
    const api={me:'me',get:async()=>({id:1,eligible:true,info:{},cycle:0,comments:[]})};
    try{ await bugs(api,store).change('claim',1); }catch{process.exitCode=2;}`;
  const run=arg=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',script,dir,arg],{stdio:'ignore'});
    child.once('error',reject);
    child.once('exit',resolve);
  });
  assert.equal(await run('die'),7);
  const codes=await Promise.all(Array.from({length:8},()=>run('claim')));
  assert.equal(codes.filter(c=>c===0).length,1);
  assert.equal(codes.filter(c=>c===2).length,7);
  assert.deepEqual(readdirSync(join(dir,hash(['space','me']))),['1.json']);
});
test('重启、删除 JSON 后仍能从评论恢复，第三方与其他讨论串不触发',async t=>{
  const {dir,comment,make,add,exec}=fixture(t);
  const old=add('submitter','原来评论');
  const {commentId}=await comment();
  assert.equal((await make().get(1)).phase,'waiting');
  rmSync(join(dir,hash(['demo','mine']),'1.json'));
  add('other','完成了');
  add('submitter','不相关',old);
  assert.equal((await make().get(1)).phase,'waiting');
  await assert.rejects(comment());
  assert.deepEqual(await exec('pending-replies'),[]);
  add('submitter','提交后提示异常',commentId);
  assert.equal((await exec('pending-replies','--app','采购'))[0].phase,'replied');
  await assert.rejects(comment(),/重复/);
  await exec('comment','1','--content','刷新页面后数据是否保留？');
  assert.equal((await make().get(1)).phase,'waiting');
});
test('发送成功但客户端超时，按远端标记恢复且不重发',async t=>{
  const {api,comment,exec,ticket}=fixture(t);
  const send=api.post;
  api.post=async(...args)=>{await send(...args);throw Error('timeout');};
  await assert.rejects(comment(),/暂停重发/);
  assert.equal((await exec('get','1')).phase,'waiting');
  await assert.rejects(comment());
  assert.equal(ticket.comments.length,1);
});
test('未知结果没有远端证据时停在复核状态',async t=>{
  const {api,comment,exec}=fixture(t);
  api.post=async()=>{throw Error('unknown');};
  await assert.rejects(comment());
  assert.equal((await exec('get','1')).phase,'review');
  await assert.rejects(comment());
});
test('提报人变化、重开和旧标识兼容',async t=>{
  const {add,ticket,exec,comment}=fixture(t);
  add('mine','【缺陷澄清#deadbeef】\n请问异常提示？');
  assert.equal((await exec('get','1')).phase,'waiting');
  ticket.cycle=1;
  await comment();
  ticket.reporter='other';
  assert.equal((await exec('get','1')).phase,'review');
});
test('处理期间变动或转派不能完成或发问，但可释放',async t=>{
  const {exec,ticket,add}=fixture(t);
  const {token}=await exec('claim','1');
  add('submitter','情况有变');
  await assert.rejects(exec('done','1','--token',token),/变更/);
  ticket.eligible=false;
  await assert.rejects(exec('comment','1','--token',token,'--content',question));
  await exec('release','1','--token',token);
});
test('坏文件不覆盖，账号与空间隔离，不同缺陷可并行',async t=>{
  const {dir}=fixture(t);
  const store=openStore(dir,'a','b');
  await store.update(1,async(_,save)=>{
    await store.update(2,(_,write)=>write({phase:'done',cycle:0}));
    save({phase:'waiting',cycle:0,marker:'m'});
  });
  assert.deepEqual(openStore(dir,'a','c').read(1),{});
  assert.deepEqual(openStore(dir,'c','b').read(2),{});
  const path=join(dir,hash(['a','b']),'1.json');
  writeFileSync(path,'{');
  await assert.rejects(store.update(1,()=>assert.fail()),/损坏/);
  assert.equal(readFileSync(path,'utf8'),'{');
});
test('拒绝不安全问题和超出应用范围的写操作',async t=>{
  const {exec,ticket}=fixture(t);
  for (const q of ['密码是什么？','@同事 如何？','见 https://example.org？','没有问句']) await assert.rejects(exec('comment','1','--content',q));
  await assert.rejects(exec('claim','1','--app','价格'));
  assert.equal(ticket.comments.length,0);
});
test('真实命令顺序对应的认领、评论、等待、提报人回复与本地完成',async t=>{
  const {exec,make,add,ticket}=fixture(t);
  const first=await exec('claim','1','--app','采购');
  await assert.rejects(exec('comment','1','--token','wrong','--content',question));
  const sent=await exec('comment','1','--token',first.token,'--content',question);
  assert.match(ticket.comments[0].text,/^【AI缺陷澄清】/);
  assert.equal((await make().get(1)).phase,'waiting');
  add('submitter','错误提示为缺少采购单号',sent.commentId);
  const client=make();
  assert.equal((await client.list({replies:true})).length,1);
  const second=await client.change('claim',1);
  assert.equal(second.comments.at(-1).sender,'提报人');
  await client.change('done',1,{token:second.token});
  assert.equal((await make().get(1)).phase,'done');
  assert.equal(ticket.comments.length,2);
});

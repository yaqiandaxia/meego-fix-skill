import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { transition } from '../scripts/state.mjs';
import { openStore,hash } from '../scripts/store.mjs';

const question='请问保存后出现什么提示？';
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'meego-fix-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let time=Date.now();
  const ticket={project:'demo',user:'mine',id:'1',owner:'mine',reporter:'author',status:'新建',
    frozen:false,revision:'version-1',cycle:0,complete:true,comments:[]};
  const call=(action,extra={})=>transition(action,{...ticket,...extra},{dir,now:()=>time});
  const phase=async(extra)=> (await call('status',extra)).phase;
  const add=(author,text,parent)=>{
    const id=String(9000000000000000001n+BigInt(ticket.comments.length));
    ticket.comments.push({author,id,text,parent});
    return id;
  };
  const ask=async()=>{
    const {token}=await call('claim');
    const result=await call('prepare',{token,question});
    return add('mine',result.content);
  };
  return {dir,ticket,call,phase,add,ask,expire:()=>{time+=3600001;},path:join(dir,hash(['demo','mine']),'1.json')};
}

test('没有责任人、冻结状态、版本、提报人或完整评论时拒绝认领',async t=>{
  const {call,dir}=fixture(t);
  for (const key of ['owner','reporter','frozen','revision','comments','complete','cycle'])
    await assert.rejects(call('claim',{[key]:undefined}));
  assert.deepEqual(readdirSync(dir),[]);
});
test('只放行本人未冻结且处于可处理状态的缺陷',async t=>{
  const {call,phase}=fixture(t);
  for (const status of ['新建','处理中','重打开','OPEN','IN PROGRESS','REOPENED']) assert.equal(await phase({status}),'ready');
  for (const patch of [{owner:'other'},{frozen:true},{status:'已解决'},{status:'挂起'},{status:'未知'}])
    await assert.rejects(call('claim',patch),/skipped/);
});
test('重复认领、过期凭证、续期与主动释放',async t=>{
  const {call,phase,expire}=fixture(t);
  const first=await call('claim');
  assert.equal(await phase(),'claimed');
  await assert.rejects(call('claim'));
  await assert.rejects(call('renew',{token:'wrong'}));
  await call('renew',{token:first.token});
  expire();
  await assert.rejects(call('done',{token:first.token}));
  const next=await call('claim');
  await assert.rejects(call('release',{token:first.token}));
  await call('release',{token:next.token});
  assert.equal(await phase(),'ready');
});
test('提问后无回读进入复核，避免超时或重试导致重复评论',async t=>{
  const {call,phase,add}=fixture(t);
  const {token}=await call('claim');
  const result=await call('prepare',{token,question});
  assert.equal(await phase(),'review');
  await assert.rejects(call('claim'),/review/);
  await assert.rejects(call('prepare',{token,question}));
  add('other',result.content);
  assert.equal(await phase(),'review');
  add('mine',result.content);
  assert.equal(await phase(),'waiting');
});
test('丢失本地文件后恢复，排除无关讨论和其他人的评论',async t=>{
  const {path,ask,add,phase,call}=fixture(t);
  const past=add('author','之前的评论');
  const id=await ask();
  rmSync(path);
  add('other','他人回复',id);
  add('author','无关回复',past);
  assert.equal(await phase(),'waiting');
  add('author','补充信息',id);
  assert.equal(await phase(),'replied');
  const {token}=await call('claim');
  await assert.rejects(call('prepare',{token,question}),/重复/);
  const result=await call('prepare',{token,question:'刷新后是否已保存？'});
  add('mine',result.content);
  assert.equal(await phase(),'waiting');
});
test('提报人变化进入复核，旧版标记兼容',async t=>{
  const {ask,phase,add}=fixture(t);
  await ask();
  assert.equal(await phase({reporter:'someone'}),'review');
  const old=add('mine','【缺陷澄清#deadbeef】旧问题？');
  assert.equal(await phase(),'waiting');
  add('author','回复',old);
  assert.equal(await phase(),'replied');
});
test('修复完成仅写本地，重打开重新处理',async t=>{
  const {call,phase,add,ask}=fixture(t);
  await ask();
  add('author','提示保存失败');
  const {token}=await call('claim');
  assert.equal((await call('done',{token})).localOnly,true);
  assert.equal(await phase(),'done');
  assert.equal(await phase({cycle:1}),'ready');
});
test('工作项、评论或责任人发生变化时中止写操作',async t=>{
  const {call,add}=fixture(t);
  const {token}=await call('claim');
  for (const patch of [{revision:'v2'},{owner:'other'},{cycle:1},{reporter:'new'},{status:'已关闭'}])
    await assert.rejects(call('done',{token,...patch}));
  add('author','新信息');
  await assert.rejects(call('prepare',{token,question}),/变化/);
  await call('release',{token});
});
test('拒绝敏感问题、不完整评论与丢失精度的 ID',async t=>{
  const {call}=fixture(t);
  const {token}=await call('claim');
  for (const question of ['密码是什么？','请发 https://example.org？','@测试 如何？','无问句','<!-- mention -->？'])
    await assert.rejects(call('prepare',{token,question}));
  const row={id:'111',author:'mine',text:'x'};
  for (const comments of [[row,row],[{...row,id:9007199254740992}],[{...row,author:''}]])
    await assert.rejects(call('status',{comments}));
  await assert.rejects(call('status',{id:'../x'}));
});
test('磁盘不存凭证、提问、原始身份和评论正文，账号与空间隔离',async t=>{
  const {call,phase,add,path}=fixture(t);
  add('author','保存按钮异常');
  const {token}=await call('claim');
  assert.ok(!readFileSync(path,'utf8').includes(token));
  await call('prepare',{token,question});
  const disk=readFileSync(path,'utf8');
  for (const value of [token,question,'author','保存按钮异常']) assert.ok(!disk.includes(value));
  assert.equal(await phase({project:'second'}),'ready');
  assert.equal(await phase({user:'new',owner:'new'}),'ready');
});
test('八进程竞争仅一个成功，进程异常退出后锁可回收',async t=>{
  const {dir,ticket}=fixture(t);
  const script=`import {openStore} from '${new URL('../scripts/store.mjs',import.meta.url)}';
    import {transition} from '${new URL('../scripts/state.mjs',import.meta.url)}';
    const dir=process.argv[1];
    if(process.argv[2]==='die') await openStore(dir,'demo','mine').update(1,()=>process.exit(7));
    try{ await transition('claim',${JSON.stringify(ticket)},{dir}); }catch{process.exitCode=2;}`;
  const run=arg=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',script,dir,arg],{stdio:'ignore'});
    child.once('error',reject);
    child.once('exit',resolve);
  });
  assert.equal(await run('die'),7);
  const codes=await Promise.all(Array.from({length:8},()=>run('claim')));
  assert.equal(codes.filter(c=>c===0).length,1);
  assert.equal(codes.filter(c=>c===2).length,7);
  assert.deepEqual(readdirSync(join(dir,hash(['demo','mine']))),['1.json']);
});
test('坏文件不覆盖，独立缺陷能并行认领',async t=>{
  const {call,path,dir}=fixture(t);
  await openStore(dir,'demo','mine').update(2,()=>call('claim'));
  writeFileSync(path,'{');
  await assert.rejects(call('claim'),/损坏/);
  assert.equal(readFileSync(path,'utf8'),'{');
});

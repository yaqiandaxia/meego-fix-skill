import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

export const hash = value => createHash('sha256').update(JSON.stringify(value,(_,v)=>
  v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)).digest('hex');

export function bugId(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw Error('缺陷 ID 无效');
  return Number(value);
}

// Publish a nonempty directory atomically. A stale owner can only remove its own unique file.
function acquire(lock) {
  const owner = process.pid+'-'+randomUUID();
  const tmp = lock+'.'+owner;
  mkdirSync(tmp,{mode:0o700});
  writeFileSync(join(tmp,owner),'',{mode:0o600});
  const unlock = (dir,name)=>{
    if (name) unlinkSync(join(dir,name));
    // Another contender may already have replaced the now-empty directory.
    try { rmdirSync(dir); }
    catch (e) { if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e; }
  };
  let acquired=false;
  try {
    for (let n=0;n<4;n++) {
      try {
        renameSync(tmp,lock);
        acquired=true;
        return ()=>unlock(lock,owner);
      } catch (e) {
        if (!['ENOTEMPTY','EEXIST','EPERM','EACCES'].includes(e.code)) throw e;
      }
      try {
        const files = readdirSync(lock);
        const old = files[0];
        if (files.length>1 || (old && !/^\d+-[a-f0-9-]{36}$/.test(old))) throw Error('无法确认锁归属');
        if (old) {
          try { process.kill(Number(old.split('-')[0]),0); throw Error('当前缺陷正在执行其他操作'); }
          catch (e) { if (e.code!=='ESRCH') throw e; }
        }
        unlock(lock,old);
      } catch (e) { if (e.code!=='ENOENT') throw e; }
    }
    throw Error('当前缺陷繁忙，稍后重试');
  } finally { if (!acquired) unlock(tmp,owner); }
}

export function openStore(base,space,user) {
  const dir=join(base,hash([space,user]));
  const file=id=>join(dir,bugId(id)+'.json');
  function read(id) {
    let raw;
    try { raw=readFileSync(file(id),'utf8'); }
    catch (e) { if (e.code==='ENOENT') return {}; throw e; }
    let record;
    try { record=JSON.parse(raw); } catch { throw Error('状态文件损坏，请先核查'); }
    if (record?.id!==bugId(id) || !['open','waiting','posting','done'].includes(record.phase) ||
        record.cycle==null || (record.lease && (!record.lease.key || !Number.isFinite(record.lease.until))))
      throw Error('状态文件不匹配，请先核查');
    return record;
  }
  async function update(id,fn) {
    mkdirSync(dir,{recursive:true,mode:0o700});
    const dest=file(id);
    const release=acquire(dest+'.lock');
    try {
      const save=record=>{
        const tmp=dest+'.'+randomUUID()+'.tmp';
        const value={...record,id:bugId(id),updated:new Date().toISOString()};
        writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
        renameSync(tmp,dest);
      };
      return await fn(read(id),save);
    } finally { release(); }
  }
  return {read,update};
}

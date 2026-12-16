import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { snapshot } from './snapshot.mjs';
import { bugId, hash, openStore } from './store.mjs';

const lifetime=3600000;
const active=new Set(['新建','处理中','重打开','OPEN','IN PROGRESS','REOPENED']);
const markerPattern=/^【AI缺陷澄清】\s*\[([a-f0-9]{12})-([a-f0-9]{12})-([a-f0-9]{12})\]/;
const legacy=/^【(?:AI缺陷澄清|缺陷澄清#[0-9a-f]{8})】/;
const tag=value=>hash(value).slice(0,12);
const normalized=text=>text.replace(/[\p{P}\s]/gu,'').toLowerCase();
const dataDir=fileURLToPath(new URL('../data/',import.meta.url));
const actions=['status','claim','renew','release','prepare','done'];

function key(value) {
  return typeof value==='string' && value.trim()!=='' && value.trim()===value;
}
function validate(t) {
  if (![t.owner,t.reporter,t.status,t.revision].every(key) ||
      !Number.isSafeInteger(t.cycle) || t.cycle<0 || typeof t.frozen!=='boolean' ||
      !Array.isArray(t.comments) || t.complete!==true)
    throw Error('缺陷快照不完整，请核对责任人、提报人、状态、版本和完整评论');
  const ids=new Set();
  for (const c of t.comments) {
    if (!key(c.id) || !key(c.author) || typeof c.text!=='string' ||
        (c.parent!=null && !key(c.parent)) || ids.has(c.id)) throw Error('评论重复或格式无效');
    ids.add(c.id);
  }
}
function checkQuestion(text) {
  if (!key(text) || text.length>420 || !/[？?]/.test(text) ||
      /https?:|@|\b(?:token|secret|password|cookie|authorization)\b|密码|密钥|令牌|验证码|身份证|手机号|【(?:AI)?缺陷澄清|[<>\x00-\x1f]|[A-Za-z0-9_-]{30,}/i.test(text))
    throw Error('请提供不含链接、凭证及敏感信息的具体问题，最多 420 字');
}
function questions(t) {
  return t.comments.filter(c=>{
    if (c.author!==t.user) return false;
    const parts=markerPattern.exec(c.text);
    return parts ? parts[1]===tag(t.cycle) : t.cycle===0 && legacy.test(c.text);
  });
}
function answered(t,q) {
  const thread=new Set([q.id]);
  for (const c of t.comments.slice(t.comments.indexOf(q)+1)) {
    if (c.parent && !thread.has(c.parent)) continue;
    thread.add(c.id);
    if (c.author===t.reporter && !legacy.test(c.text) && c.text.trim()) return true;
  }
  return false;
}
function phaseOf(t,record,now) {
  if (t.owner!==t.user || t.frozen || !active.has(t.status)) return 'skipped';
  if (record.phase==='done') return 'done';
  if (record.lease?.until>now) return 'claimed';
  const all=questions(t);
  if (record.marker && !all.some(c=>c.text.startsWith(record.marker))) return 'review';
  const q=all.at(-1);
  if (!q) return 'ready';
  const reporter=markerPattern.exec(q.text)?.[2] ?? record.reporter;
  if (reporter && reporter!==tag(t.reporter)) return 'review';
  return answered(t,q)?'replied':'waiting';
}

// Only state is written locally. The caller owns all Meegle requests and re-reads.
export async function transition(action,t,{dir=dataDir,now=Date.now}={}) {
  if (!actions.includes(action) || !key(t?.project) || !key(t.user)) throw Error('操作或身份信息无效');
  const id=bugId(t.id);
  const store=openStore(dir,t.project,t.user);
  if (action!=='release') validate(t);
  function apply(old,save) {
    const owns=r=>key(t.token) && r.lease?.key===hash(t.token);
    if (action==='release') {
      if (!owns(old)) throw Error('认领凭证不匹配');
      const {lease,...rest}=old;
      save(rest);
      return {id,released:true};
    }
    const r=old.cycle===t.cycle ? old : {cycle:t.cycle,phase:'open'};
    const at=now();
    const phase=phaseOf(t,r,at);
    const version=hash([t.owner,t.reporter,t.status,t.revision,t.comments.map(c=>[c.id,c.author,c.parent??null,c.text])]);
    if (action==='status') return {id,phase,...(phase==='claimed'?{until:r.lease.until}:{})};
    if (action==='claim') {
      if (!['ready','replied'].includes(phase)) throw Error('暂不能认领，当前状态 '+phase);
      const token=randomUUID();
      const lease={key:hash(token),until:at+lifetime,version};
      save({...r,lease});
      return {id,phase:'claimed',token,until:lease.until};
    }
    if (phase!=='claimed' || !owns(r)) throw Error('凭证无效、认领过期或缺陷已不可处理');
    if (r.lease.version!==version) throw Error('缺陷或评论已变化，请释放后重新核对');
    if (action==='renew') {
      r.lease.until=at+lifetime;
      save(r);
      return {id,until:r.lease.until};
    }
    if (action==='done') {
      save({cycle:t.cycle,phase:'done'});
      return {id,phase:'done',localOnly:true};
    }
    checkQuestion(t.question);
    if (questions(t).some(c=>normalized(c.text.replace(markerPattern,'').replace(legacy,''))===normalized(t.question)))
      throw Error('已阻止重复提问');
    const reporter=tag(t.reporter);
    const marker='【AI缺陷澄清】['+tag(t.cycle)+'-'+reporter+'-'+tag(randomUUID())+']';
    save({cycle:t.cycle,phase:'posting',marker,reporter});
    return {id,phase:'posting',content:marker+'\n'+t.question};
  }
  return action==='status'?apply(store.read(id)):store.update(id,apply);
}

async function main() {
  const [action,...args]=process.argv.slice(2);
  if (!action || action==='--help') return {actions,usage:'ACTION [DIR ID [APP]], see SKILL.md'};
  if (!actions.includes(action) || (![2,3].includes(args.length) && !(action==='release' && !args.length))) throw Error('请使用 --help 查看操作');
  const fromCLI=args.length>0;
  const data=fromCLI?snapshot(...args):{};
  if (fromCLI && ['status','claim'].includes(action)) return transition(action,data);
  let input;
  try { input=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,'')); }
  catch { throw Error('标准输入需要一个 UTF-8 JSON 对象'); }
  return transition(action,fromCLI?{...data,token:input.token,question:input.question}:input);
}
if (process.argv[1] && realpathSync(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  main().then(result=>console.log(JSON.stringify(result))).catch(error=>{
    console.error(JSON.stringify({error:error.message}));
    process.exitCode=1;
  });
}

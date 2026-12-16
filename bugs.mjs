import { randomUUID } from 'node:crypto';
import { hash, bugId } from './store.mjs';

const lifetime=60*60*1000;
const markerPattern=/^【AI缺陷澄清】\s*\[([a-f0-9]{12})-([a-f0-9]{12})-([a-f0-9]{12})\]/;
const legacy=/^【(?:AI缺陷澄清|缺陷澄清#[0-9a-f]{8})】/;
const tag=value=>hash(value).slice(0,12);
const normalized=text=>text.replace(/[\p{P}\s]/gu,'').toLowerCase();
function checkQuestion(text) {
  if (!text || text.length>420 || !/[？?]/.test(text) ||
      /https?:|@|\b(?:token|secret|password|cookie|authorization)\b|密码|密钥|令牌|验证码|身份证|手机号|【(?:AI)?缺陷澄清|[\x00-\x09\x0b-\x1f]|[A-Za-z0-9_-]{30,}/i.test(text))
    throw Error('请提供不含链接、凭证及敏感信息的具体问题，最多 420 字');
}
function questions(t,me) {
  return t.comments.filter(c=>{
    if (c.author!==me) return false;
    const parts=markerPattern.exec(c.text);
    return parts ? parts[1]===tag(t.cycle) : Number(t.cycle)===0 && legacy.test(c.text);
  });
}
function answered(t,q) {
  const thread=new Set([String(q.id)]);
  for (const c of t.comments.slice(t.comments.indexOf(q)+1)) {
    if (c.parent && !thread.has(String(c.parent))) continue;
    thread.add(String(c.id));
    if (c.author===t.reporter && !legacy.test(c.text) && c.text.trim()) return true;
  }
  return false;
}
function current(t,old) {
  return old.cycle===t.cycle ? old : {cycle:t.cycle,phase:'open'};
}
function status(t,me,r,now) {
  if (!t.eligible) return 'skipped';
  if (r.phase==='done') return 'done';
  if (r.lease?.until>now) return 'claimed';
  const all=questions(t,me);
  const q=all.at(-1);
  if (['posting','waiting'].includes(r.phase) && !all.some(c=>c.text.startsWith(r.marker))) return 'review';
  if (!q) return 'ready';
  const reporter=markerPattern.exec(q.text)?.[2] ?? r.reporter;
  if (reporter && reporter!==tag(t.reporter)) return 'review';
  return answered(t,q)?'replied':'waiting';
}
function view(t,me,r,now,detail=false) {
  const item={id:t.id,title:t.info.标题,app:t.app,status:t.status,phase:status(t,me,r,now)};
  if (item.phase==='claimed') item.until=new Date(r.lease.until).toISOString();
  if (detail) {
    item.detail=t.info;
    item.comments=t.comments.map(c=>({
      id:String(c.id),parent:c.parent?String(c.parent):null,at:c.at,
      sender:c.author===me && legacy.test(c.text)?'工具提问':c.author===t.reporter?'提报人':c.author===me?'本人':'其他人',
      text:c.text,
    }));
  }
  return item;
}

export function bugs(api,store,now=Date.now) {
  async function get(id) {
    const t=await api.get(bugId(id));
    if (!t) throw Error('缺陷不存在或 BUG 责任人不是当前用户');
    return view(t,api.me,current(t,store.read(id)),now(),true);
  }
  async function list({ids,app,all=false,replies=false}={}) {
    const result=[];
    const rows=ids ? [...new Set(ids.map(bugId))].map(id=>({id})) : await api.list();
    for (const row of rows) {
      if (!ids && ((!all && !api.eligible(row)) || (app && api.application(row)!==app))) continue;
      const t=ids ? await api.get(row.id) : await api.detail(row);
      if (!t || (!all && !t.eligible) || (app && t.app!==app)) continue;
      const item=view(t,api.me,current(t,store.read(t.id)),now());
      if (!replies || item.phase==='replied') result.push(item);
    }
    return result;
  }
  async function change(action,id,{token,content,app}={}) {
    id=bugId(id);
    return store.update(id,async(old,save)=>{
      const owns=r=>Boolean(token && r.lease && r.lease.key===hash(token));
      if (action==='release') {
        if (!owns(old)) throw Error('认领凭证不匹配');
        const {lease,...rest}=old;
        save(rest);
        return {id,released:true};
      }
      const t=await api.get(id);
      if (!t?.eligible || (app && t.app!==app)) throw Error('缺陷已转派、已冻结或超出处理范围');
      const r=current(t,old);
      const phase=status(t,api.me,r,now());
      if (action==='claim') {
        if (!['ready','replied'].includes(phase)) throw Error('暂不能认领，当前状态 '+phase);
        const key=randomUUID();
        const lease={key:hash(key),until:now()+lifetime,version:hash(t)};
        save({...r,lease});
        return {...view(t,api.me,{...r,lease},now(),true),token:key};
      }
      if (phase==='claimed') {
        if (!owns(r)) throw Error('已有会话认领，凭证不匹配');
        if (r.lease.version!==hash(t)) throw Error('缺陷或评论已变更，请释放后重新读取');
      } else if (action!=='comment' || token || !['ready','replied'].includes(phase)) {
        throw Error('当前状态为 '+phase+'，请先核对认领或已有提问');
      }
      if (action==='renew') {
        r.lease.until=now()+lifetime;
        save(r);
        return {id,until:new Date(r.lease.until).toISOString()};
      }
      if (action==='done') {
        save({cycle:t.cycle,phase:'done'});
        return {id,phase:'done',localOnly:true};
      }
      if (action!=='comment') throw Error('未知操作');
      const question=content?.trim();
      checkQuestion(question);
      if (questions(t,api.me).some(c=>normalized(c.text.replace(markerPattern,'').replace(legacy,''))===normalized(question)))
        throw Error('已阻止重复提问');
      const uuid=randomUUID();
      const reporter=tag(t.reporter);
      const marker='【AI缺陷澄清】['+tag(t.cycle)+'-'+reporter+'-'+tag(uuid)+']';
      const intent={cycle:t.cycle,phase:'posting',marker,reporter};
      save(intent);
      try {
        await api.post(id,marker+'\n'+question,uuid);
        const published=(await api.comments(id)).find(c=>c.author===api.me && c.text.startsWith(marker));
        if (!published) throw Error('未读到已发评论');
        save({...intent,phase:'waiting',commentId:String(published.id)});
        return {id,phase:'waiting',commentId:String(published.id)};
      } catch (error) {
        throw Error('评论结果待核对，已暂停重发。'+error.message);
      }
    });
  }
  return {get,list,change};
}

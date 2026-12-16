import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bugId } from './store.mjs';

function check(value,field) {
  if (!value) throw Error('请重新核对官方输出：'+field);
}
function one(list,name) {
  const hits=list.filter(x=>x.name===name);
  check(hits.length===1,name);
  return hits[0];
}
function user(value) {
  if (value?.user_value?.user_key) return value.user_value.user_key;
  if (value?.user_value_list?.length===1) return value.user_value_list[0].user_key;
  return undefined;
}

// Join the current user's MQL row with the official detail and comment pages.
// Some user fields are present by name only in workitem get --fields _all.
export function snapshot(dir,expectedId,app) {
  const id=bugId(expectedId);
  function read(file) {
    try {
      return JSON.parse(readFileSync(join(dir,file+'.json'),'utf8').replace(/^\uFEFF/,''),(_,v,c)=>
        typeof v==='number' && Number.isInteger(v) && !Number.isSafeInteger(v)?c.source:v);
    } catch { throw Error('缺少或无法解析 '+file+'.json'); }
  }
  const me=read('me').user_key;
  const query=read('query');
  const detail=read('item');
  const attr=detail.work_item_attribute;
  const project=attr?.owned_project?.key;
  check(project && me && attr.work_item_type?.key==='issue' && String(attr.work_item_id)===String(id),'空间、账号、类型或 ID');
  const rows=Object.values(query.data??{}).flat().filter(row=>
    row.moql_field_list?.some(f=>f.key==='work_item_id' && String(f.value?.long_value)===String(id)));
  check(rows.length===1,'MQL 缺陷 ID');
  const fields=rows[0].moql_field_list;
  const owner=one(fields,'BUG责任人').value;
  const reporter=one(fields,'提报人');
  const assigned=owner?.user_value_list?.some(x=>x.user_key===me) ? me : user(owner);
  check(assigned,'BUG责任人');
  const reportedBy=reporter.value_type || reporter.value ? user(reporter.value) : attr.create_by?.key;
  check(reportedBy,'提报人');
  const status=attr.work_item_status?.name;
  check(status && one(fields,'状态').value?.key_label_value_list?.[0]?.label===status,'状态');
  if (app) {
    const value=one(fields,'应用').value;
    check((value?.key_label_value_list??[]).some(x=>x.label===app) || value?.string_value===app,'应用');
  }
  const all=[...detail.work_item_fields];
  let more=detail.pagination?.has_more;
  for (let i=2;more;i++) {
    check(i<=100,'详情页数');
    const next=read('item-'+i);
    check(String(next.work_item_attribute?.work_item_id)===String(id) &&
      next.work_item_attribute?.update_time===attr.update_time,'详情分页');
    all.push(...next.work_item_fields);
    more=next.pagination?.has_more;
  }
  check(more===false,'详情完整性');
  const flag=name=>{
    const v=String(one(all,name).value);
    check(['true','false'].includes(v),name);
    return v==='true';
  };
  const cycle=one(all,'重打开次数').value;
  check(/^\d+$/.test(String(cycle)),'重打开次数');
  const comments=[];
  let total;
  for (let i=1;i<=500;i++) {
    const page=read('comments-'+i);
    const p=page.pagination;
    total??=p?.total;
    check(Number.isSafeInteger(total) && p?.page_num===i && p.total===total,'评论分页');
    for (const c of page.comments??[]) {
      check(/^\d+$/.test(String(c.comment_id)) && c.created_at &&
        (!c.work_item_id || String(c.work_item_id)===String(id)),'评论 ID 和时间');
      const parent=c.parent_id || c.reply_id || c.reply_comment_id || c.parent_comment_id;
      comments.push({id:String(c.comment_id),author:c.creator,at:c.created_at,
        text:(c.content??'').trim(),parent:parent && String(parent)!=='0'?String(parent):null});
    }
    if (comments.length===total) break;
    check(i<p.total_pages && page.comments?.length,'评论页数');
  }
  check(comments.length===total,'评论完整性');
  comments.sort((a,b)=>String(a.at).localeCompare(String(b.at)) || Number(BigInt(a.id)-BigInt(b.id)));
  return {project,user:me,id,owner:assigned,reporter:reportedBy,status,cycle:Number(cycle),
    frozen:flag('是否冻结') || flag('是否完成'),revision:attr.update_time,complete:true,comments};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { snapshot } from '../scripts/snapshot.mjs';
import { transition } from '../scripts/state.mjs';

function sample(t) {
  const dir=mkdtempSync(join(tmpdir(),'meegle-in-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const save=(name,obj)=>writeFileSync(join(dir,name+'.json'),'\uFEFF'+JSON.stringify(obj));
  const fields=[
    {key:'work_item_id',value:{long_value:123}},
    {name:'状态',value:{key_label_value_list:[{label:'新建'}]}},
    {name:'应用',value:{key_label_value_list:[{label:'采购'}]}},
    {name:'BUG责任人',value:{user_value:{user_key:'mine'}}},
    {name:'提报人',value:{user_value:{user_key:'reporter'}}},
  ];
  const query=()=>save('query',{data:{'1':[{moql_field_list:fields}]}});
  const item={pagination:{has_more:false},work_item_attribute:{
    owned_project:{key:'offline-'+process.pid},work_item_id:'123',work_item_type:{key:'issue'},
    create_by:{key:'creator'},work_item_status:{name:'新建'},update_time:'2026-01-02T00:00:00Z'},
    work_item_fields:[{name:'是否冻结',value:'false'},{name:'是否完成',value:'false'},
      {name:'BUG责任人'},{name:'提报人'},{name:'重打开次数',value:'0'}]};
  const comments={pagination:{total:0,page_num:1,total_pages:0},comments:[]};
  query();save('item',item);save('me',{user_key:'mine'});save('comments-1',comments);
  return {dir,save,fields,query,item,comments,read:()=>snapshot(dir,'123','采购')};
}
test('按 MQL 解析人员，详情无值时不误取创建人，明确为空才回退',t=>{
  const {read,fields,query}=sample(t);
  assert.equal(read().owner,'mine');
  assert.equal(read().reporter,'reporter');
  fields[4].value=null;
  query();
  assert.equal(read().reporter,'creator');
  fields[4].value={user_value:{name_cn:'姓名'}};
  query();
  assert.throws(read,/提报人/);
});
test('阻止跨 ID、应用和状态不一致的处理',t=>{
  const {dir,fields,query,read}=sample(t);
  assert.throws(()=>snapshot(dir,124),/ID/);
  assert.throws(()=>snapshot(dir,123,'销售'),/应用/);
  fields[1].value.key_label_value_list[0].label='已关闭';
  query();
  assert.throws(read,/状态/);
});
test('必须读齐详情及评论，保留 19 位评论 ID 并按时间排序',t=>{
  const {item,comments,save,read}=sample(t);
  item.pagination.has_more=true;save('item',item);
  assert.throws(read,/item-2/);
  save('item-2',{...item,pagination:{has_more:false},work_item_fields:[]});
  const c={comment_id:'9000000000000000002',created_at:'2026-01-03 10:00:02',creator:'reporter',content:'补充'};
  comments.pagination={page_num:1,total:2,total_pages:2};
  comments.comments=[c];save('comments-1',comments);
  assert.throws(read,/comments-2/);
  save('comments-2',{pagination:{...comments.pagination,page_num:2},comments:[{...c,comment_id:'9000000000000000001',created_at:'2026-01-03 10:00:01'}]});
  assert.equal(read().comments[0].id,'9000000000000000001');
});
test('官方格式读入、认领、生成提问、回读、回复和重新认领',async t=>{
  const {read,dir,comments,save}=sample(t);
  const step=(action,extra)=>transition(action,{...read(),...extra},{dir:join(dir,'data')});
  const {token}=await step('claim');
  const {content}=await step('prepare',{token,question:'出现什么提示？'});
  comments.comments.push({comment_id:'9000000000000000001',creator:'mine',content,created_at:'2026-01-02 10:00:00'});
  comments.pagination.total=1;save('comments-1',comments);
  assert.equal((await step('status')).phase,'waiting');
  comments.comments.push({comment_id:'9000000000000000002',creator:'reporter',content:'保存失败',created_at:'2026-01-02 10:01:00'});
  comments.pagination.total=2;save('comments-1',comments);
  assert.equal((await step('status')).phase,'replied');
  assert.equal((await step('claim')).phase,'claimed');
});
test('命令行 status 只读且输出 JSON，缺失文件时返回非零', t=>{
  const {dir}=sample(t);
  const run=()=>spawnSync(process.execPath,['scripts/state.mjs','status',dir,'123','采购'],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(JSON.parse(run().stdout).phase,'ready');
  rmSync(join(dir,'item.json'));
  assert.equal(run().status,1);
});

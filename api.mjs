import { setTimeout as pause } from 'node:timers/promises';

const field = (row, key) => row.fields?.find(f => f.field_key === key)?.field_value;
export const parse = text => JSON.parse(text, (key,value,context) =>
  typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) ? context.source : value);

const idOf = row => {
  if (typeof row.id === 'string' && /^[1-9]\d*$/.test(row.id)) return row.id;
  if (!Number.isSafeInteger(row.id) || row.id < 1) throw Error('记录 ID 格式异常');
  return row.id;
};
const active = new Set(['OPEN', 'IN PROGRESS', 'REOPENED']);
const labels = {OPEN:'新建', 'IN PROGRESS':'处理中', REOPENED:'重打开'};
export async function collect(load) {
  const rows = new Map();
  let total;
  for (let page = 1; page <= 500; page++) {
    const {data, pagination} = await load(page);
    total ??= pagination?.total;
    if (!Number.isSafeInteger(total) || total < 0 || pagination?.total !== total ||
        pagination.page_num !== page || !Array.isArray(data ?? [])) throw Error('分页信息异常或数据已变化');
    for (const row of data ?? []) {
      if (rows.has(idOf(row))) throw Error('分页重复，稍后重新读取');
      rows.set(row.id, row);
    }
    if (rows.size === total) return [...rows.values()];
    if (!data?.length || rows.size > total) break;
  }
  throw Error('未能完整读取列表');
}

export class Meego {
  constructor(env) {
    for (const key of ['MEEGO_PLUGIN_ID','MEEGO_PLUGIN_SECRET','MEEGO_USER_KEY','MEEGO_PROJECT_KEY']) {
      if (!env[key]) throw Error('缺少配置 '+key);
    }
    this.env = env;
    this.me = env.MEEGO_USER_KEY;
    this.space = env.MEEGO_PROJECT_KEY;
    this.root = '/' + encodeURIComponent(this.space);
    this.path = this.root + '/work_item/issue';
  }

  async request(path, body, idem) {
    const headers = {'Content-Type':'application/json'};
    if (path !== '/authen/plugin_token') {
      if (!this.token || Date.now() >= this.expires) {
        const {data} = await this.request('/authen/plugin_token', {
          plugin_id:this.env.MEEGO_PLUGIN_ID, plugin_secret:this.env.MEEGO_PLUGIN_SECRET, type:0,
        });
        if (!data?.token || !(data.expire_time > 0)) throw Error('插件凭证无效');
        this.token = data.token;
        this.expires = Date.now() + (data.expire_time - 60) * 1000;
      }
      Object.assign(headers, {'X-PLUGIN-TOKEN':this.token,'X-USER-KEY':this.me,'x-auth-mode':'1'});
    }
    if (idem) headers['X-IDEM-UUID'] = idem;
    for (let attempt = 1; ; attempt++) {
      await pause(160);
      const response = await fetch('https://project.feishu.cn/open_api'+path, {
        headers, method:body ? 'POST':'GET', body:JSON.stringify(body),
        signal:AbortSignal.timeout(20000), redirect:'error',
      });
      if (!idem && attempt < 3 && (response.status === 429 || response.status >= 500)) {
        await pause(1000 * attempt);
        continue;
      }
      const raw = await response.text();
      let result;
      try { result = parse(raw); } catch { throw Error('Meego 响应格式错误 HTTP '+response.status); }
      const code = result.err_code ?? result.err?.code ?? result.code ?? result.error?.code;
      if (!response.ok || code !== 0) throw Error('Meego '+path.split('/').at(-1).split('?')[0]+' HTTP '+response.status+' 错误码 '+(code ?? '未知'));
      return result;
    }
  }

  async prepare(expectedName, expectedSlug) {
    const {data:users} = await this.request('/user/query',{user_keys:[this.me]});
    const user = users?.[0];
    if (users?.length !== 1 || user.user_key !== this.me || (user.name_cn ?? user.name) !== expectedName)
      throw Error('Meego 身份与配置不匹配，已停止');
    this.slug = expectedSlug;
    const {data} = await this.request(this.root+'/field/all',{work_item_type_key:'issue'});
    this.fields = new Map(data.map(f=>[f.field_key,f]));
    for (const [key,name] of Object.entries({field_b16c4b:'BUG责任人',field_251294:'提报人',field_9d6348:'应用',description:'详细描述',work_item_status:'状态'})) {
      if (this.fields.get(key)?.field_name !== name) throw Error('空间字段已变化 '+name);
    }
    this.statuses = new Map(this.fields.get('work_item_status').options.map(x=>[x.value,x.label]));
    for (const [key,name] of Object.entries(labels)) if (this.statuses.get(key)!==name) throw Error('状态定义变化 '+name);
  }

  mine(row) {
    if (row.project_key !== this.space || row.simple_name !== this.slug || row.work_item_type_key !== 'issue')
      throw Error('空间或工作项类型不匹配');
    return field(row,'field_b16c4b') === this.me && !row.deleted_at;
  }

  eligible(row) {
    return this.mine(row) && active.has(row.work_item_status?.state_key) &&
      !row.work_item_status.is_archived_state && !field(row,'is_frozen');
  }

  async list() {
    const rows = await collect(page_num=>this.request(this.path+'/search/params',{
      search_group:{conjunction:'AND',search_params:[{param_key:'field_b16c4b',operator:'=',value:[this.me]}],search_groups:[]},
      page_num,page_size:50,
    }));
    return rows.filter(x=>this.mine(x));
  }

  async comments(id) {
    const rows = await collect(page=>this.request(this.path+'/'+id+'/comments?page_num='+page+'&page_size=50'));
    return rows.map(x=>{
      if (String(x.work_item_id) !== String(id) || !x.operator || !Number.isSafeInteger(x.created_at) || typeof x.content !== 'string')
        throw Error('评论结构不匹配，已停止本单');
      return {id:x.id,author:x.operator,at:x.created_at,text:x.content.trim(),parent:x.parent_id || x.reply_id || x.reply_comment_id || null};
    }).sort((a,b)=>a.at-b.at || Number(BigInt(a.id)-BigInt(b.id)));
  }

  application(row) {
    const value = field(row,'field_9d6348');
    const label = this.fields.get('field_9d6348')?.options?.find(x=>x.value===value)?.label;
    return String(value?.label || value?.name || label || value?.value || value || '').trim();
  }

  async get(id) {
    const {data} = await this.request(this.path+'/query',{work_item_ids:[id]});
    const row = data?.[0];
    if (!row || String(idOf(row))!==String(id) || !this.mine(row)) return null;
    return this.detail(row);
  }

  async detail(row) {
    if (!this.mine(row)) throw Error('缺陷不属于当前用户');
    const id = idOf(row);
    const reporter = field(row,'field_251294') || row.created_by;
    if (!reporter || typeof reporter !== 'string') throw Error('无法确认提报人');
    const info = {标题:row.name};
    for (const key of ['description','field_4e48be','field_947dcf','field_936a79','field_9d6348','business','field_92beed','field_897169']) {
      const value = field(row,key);
      const meta = this.fields.get(key);
      if (!value || !meta) continue;
      const label = opts => opts?.map(x=>x.value===value?x.label:label(x.children)).find(Boolean);
      info[meta.field_name] = value.label || label(meta.options) || value;
    }
    info.附件数量 = field(row,'multi_attachment')?.length ?? 0;
    const reopens=Number(field(row,'field_631267') || 0);
    const history=row.work_item_status.history?.filter(h=>h.state_key==='REOPENED').length ?? 0;
    if (!Number.isSafeInteger(reopens) || reopens<0) throw Error('重打开次数格式异常');
    return {id, reporter, info, app:this.application(row), eligible:this.eligible(row),
      comments:await this.comments(id),
      cycle:Math.max(reopens,history),
      status:this.statuses.get(row.work_item_status.state_key) ?? row.work_item_status.state_key};
  }

  async post(id, content, idem) {
    const {data} = await this.request(this.path+'/'+id+'/comment/create',{content},idem);
    return typeof data === 'object' ? data?.id : data;
  }
}

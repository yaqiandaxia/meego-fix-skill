#!/usr/bin/env node
import { parseArgs, parseEnv } from 'node:util';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Meego } from './api.mjs';
import { bugs } from './bugs.mjs';
import { openStore, bugId } from './store.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const usage=[
  'meego bug list [--mine] [--unresolved | --all] [--app 应用] [--ids ID,ID]',
  'meego bug pending-replies [--app 应用] [--ids ID,ID]',
  'meego bug get|comments|claim ID [--app 应用]',
  'meego bug comment ID --content 问题 [--token 认领凭证] [--app 应用]',
  'meego bug renew|release|done ID --token 认领凭证',
];
export function parseCommand(args) {
  if (!args.length || args.includes('--help')) return {help:usage};
  const {values,tokens,positionals:[group,action,...positionals]}=parseArgs({args,allowPositionals:true,tokens:true,
    options:{mine:{type:'boolean'},unresolved:{type:'boolean'},all:{type:'boolean'},app:{type:'string'},
      ids:{type:'string'},content:{type:'string'},token:{type:'string'}}});
  const names=tokens.filter(t=>t.kind==='option').map(t=>t.name);
  if (new Set(names).size!==names.length) throw Error('请勿重复指定筛选或写入参数，多个 ID 使用逗号分隔');
  const allowed={list:['mine','unresolved','all','app','ids'],'pending-replies':['app','ids','mine','unresolved'],
    get:['app'],comments:['app'],claim:['app'],renew:['token'],release:['token'],done:['token'],comment:['content','token','app']};
  if (group!=='bug' || !Object.hasOwn(allowed,action) || Object.keys(values).some(k=>!allowed[action].includes(k)))
    throw Error('命令或参数不正确，请运行 meego --help');
  if (values.all && values.unresolved) throw Error('不能同时指定 --all 和 --unresolved');
  if (values.app!==undefined && !values.app.trim()) throw Error('应用不能为空');
  if (values.ids!==undefined) values.ids=values.ids.split(',').map(s=>bugId(s.trim()));
  if (['renew','release','done'].includes(action) && !values.token) throw Error('缺少 --token');
  if (action==='comment' && !values.content?.trim()) throw Error('缺少 --content');
  const single=!['list','pending-replies'].includes(action);
  if (positionals.length!==(single?1:0)) throw Error('缺陷 ID 数量错误');
  return {action,id:single?bugId(positionals[0]):undefined,options:values};
}
export async function execute(command,client) {
  const {action,id,options}=command;
  if (!id) return client.list({...options,replies:action==='pending-replies'});
  if (action==='get' || action==='comments') {
    const item=await client.get(id);
    if (options.app && options.app!==item.app) throw Error('应用不匹配');
    return action==='get'?item:item.comments;
  }
  return client.change(action,id,options);
}
async function run() {
  const command=parseCommand(process.argv.slice(2));
  if (command.help) return command;
  let env;
  try { env=parseEnv(readFileSync(join(root,'.env'),'utf8')); }
  catch { throw Error('请在工具目录中按 .env.example 配置独立 .env'); }
  if (!env.MEEGO_USER_NAME || !env.MEEGO_PROJECT_SLUG) throw Error('缺少用户姓名或空间短名');
  const api=new Meego(env);
  const store=openStore(join(root,'data'),api.space,api.me);
  if (command.action!=='release') await api.prepare(env.MEEGO_USER_NAME,env.MEEGO_PROJECT_SLUG);
  return execute(command,bugs(api,store));
}
if (process.argv[1] && realpathSync(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  run().then(result=>console.log(JSON.stringify(result))).catch(error=>{
    console.error(JSON.stringify({error:error.message}));
    process.exitCode=1;
  });
}

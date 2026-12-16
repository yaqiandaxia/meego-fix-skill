import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
const home=homedir();
const targets={
  codex:join(process.env.CODEX_HOME || join(home,'.codex'),'skills','meego-bug'),
  qoder:join(home,'.qoder','skills','meego-bug'),
  ...(process.platform==='win32'?{}:{cli:join(home,'.local','bin','meego')}),
};
const names=process.argv.slice(2);
if (!names.length || names.some(n=>!Object.hasOwn(targets,n))) {
  console.error('用法 node install.mjs '+Object.keys(targets).join(' '));
  process.exitCode=1;
} else for (const name of names) {
  const dest=targets[name];
  const src=name==='cli'?join(root,'meego.mjs'):root;
  mkdirSync(dirname(dest),{recursive:true});
  try { symlinkSync(src,dest,name==='cli'?'file':process.platform==='win32'?'junction':'dir'); }
  catch (e) {
    if (e.code!=='EEXIST' || realpathSync(dest)!==realpathSync(src)) throw e;
  }
  console.log(dest);
}

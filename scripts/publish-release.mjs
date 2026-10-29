/** Publish the already-tested, committed version. Never logs credentials. */
import {readFile,readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const repository='Encrypia/zotero-paper-enricher';
async function main(){
 const pkg=JSON.parse(await readFile(path.join(root,'package.json'),'utf8')),manifest=JSON.parse(await readFile(path.join(root,'src/manifest.json'),'utf8'));
 if(pkg.version!==manifest.version)throw Error('Package and manifest versions differ');
 if(!/^\d+\.\d+\.\d+$/.test(pkg.version))throw Error('Invalid release version');
 const version=pkg.version,tag='v'+version,name=`paper-enricher-${version}.xpi`,bytes=await readFile(path.join(root,'release',name));
 const packaged=JSON.parse(execFileSync('python',['-c',"import json,sys,zipfile;print(zipfile.ZipFile(sys.argv[1]).read('manifest.json').decode('utf-8'))",path.join(root,'release',name)],{encoding:'utf8',stdio:['pipe','pipe','pipe']}));
 if(packaged.version!==version)throw Error('XPI manifest version differs');
 const hash=createHash('sha256').update(bytes).digest('hex');
 if(git('status','--porcelain'))throw Error('Commit version changes before publishing; worktree must be clean');
 const remote=git('remote','get-url','origin');if(!remote.includes(repository))throw Error('Git origin is not the authorized repository');
 let notesPath=process.argv[process.argv.indexOf('--notes')+1];
 if(!process.argv.includes('--notes')){const candidates=(await readdir(path.join(root,'docs/release'))).filter(name=>name.startsWith(version+'-')&&name.endsWith('.md'));if(candidates.length!==1)throw Error('Supply --notes with this version release notes');notesPath='docs/release/'+candidates[0];}
 const notes=await readFile(path.resolve(root,notesPath),'utf8');
 let token=process.env.GH_TOKEN||process.env.GITHUB_TOKEN;
 if(!token){try{const value=execFileSync('git',['credential','fill'],{cwd:root,input:`protocol=https\nhost=github.com\npath=${repository}.git\n\n`,encoding:'utf8',stdio:['pipe','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'},timeout:15000});token=value.split(/\r?\n/).find(line=>line.startsWith('password='))?.slice(9);}catch{}}
 if(!token)throw Error('GitHub authentication unavailable');
 const headers={Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
 const api=async(route,method='GET',body)=>{
  const response=await fetch('https://api.github.com/repos/'+repository+route,{method,headers:{...headers,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
  if(response.status===404)return null;
  if(!response.ok)throw Error(`GitHub ${method} ${route}: HTTP ${response.status}`);
  return response.json();
 };
 const repo=await api('');if(!repo?.private)throw Error('Authorized repository is unavailable or is not private');
 const revision=git('rev-parse','HEAD');if(!await api('/commits/'+revision))throw Error('Push the version commit before publishing');
 let release=await api('/releases/tags/'+tag);
 if(!release)release=await api('/releases','POST',{tag_name:tag,target_commitish:revision,name:tag,body:notes+'\n\nXPI SHA256: `'+hash+'`',draft:false,prerelease:false});
 if(!release)throw Error('Release creation failed');
 const existing=release.assets.find(asset=>asset.name===name);
 if(existing){
  if(existing.digest==='sha256:'+hash){console.log(JSON.stringify({version,url:release.html_url,asset:name,sha256:hash,alreadyUploaded:true}));return;}
  throw Error('An asset with this name already exists; refuse to replace different or unverified bytes');
 }
 const upload=release.upload_url.replace(/\{.*$/,'')+'?name='+encodeURIComponent(name)+'&label='+encodeURIComponent('SHA256 '+hash);
 const response=await fetch(upload,{method:'POST',headers:{...headers,'Content-Type':'application/x-xpinstall'},body:bytes,signal:AbortSignal.timeout(90000)});
 if(!response.ok)throw Error('XPI upload failed: HTTP '+response.status);
 const asset=await response.json();if(asset.size!==bytes.length||asset.digest&&asset.digest!=='sha256:'+hash)throw Error('Uploaded asset verification failed');
 console.log(JSON.stringify({version,url:release.html_url,asset:asset.name,bytes:asset.size,sha256:hash}));
}
main().catch(error=>{console.error(error.message);process.exitCode=1});

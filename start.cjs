'use strict';

// A plain checkout has no dependencies yet. Import the server only after
// installing the exact versions from the lockfile on the first run.
const fs=require('node:fs');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');

function prepare() {
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22 || (major===22 && minor<14))
    throw Error('Install Node.js 22.14 or newer with npm. Node.js 24 is recommended.');
  const {packages}=require('./package-lock.json');
  const missing=Object.entries(packages).some(([folder,info])=>{
    if(!folder)return false;
    try {
      return JSON.parse(fs.readFileSync(path.join(__dirname,folder,'package.json'),'utf8')).version!==info.version;
    } catch {return true}
  });
  if(!missing)return;
  const args=['ci','--ignore-scripts','--no-audit','--no-fund','--prefer-offline'];
  if(process.env.npm_execpath)args.unshift(process.env.npm_execpath);
  else if(process.platform==='win32')throw Error('Start with npm start in the project directory.');
  console.log('Installing locked dependencies with npm…');
  const result=spawnSync(process.env.npm_execpath?process.execPath:'npm',args,{cwd:__dirname,stdio:'inherit'});
  if(result.error || result.status!==0)throw Error('Dependency installation failed. Check npm access or your local npm cache and retry.');
}

function openBrowser(url) {
  const args=process.platform==='darwin'?['open',url]:
    process.platform==='win32'?['rundll32.exe','url.dll,FileProtocolHandler',url]:['xdg-open',url];
  const child=spawn(args[0],args.slice(1),{stdio:'ignore'});
  const fallback=()=>console.log('Open '+url+' in your browser.');
  child.on('error',fallback);
  child.on('exit',code=>{if(code)fallback()});
}

async function main() {
  prepare();
  if(process.argv.includes('--install-only'))return;
  // The Docker image starts server.cjs directly. This launcher is always local.
  process.env.IN_CONTAINER='0';
  const server=await require('./server.cjs').start();
  const url='http://127.0.0.1:'+server.address().port+'/';
  console.log('EchoBIM Site · '+url);
  console.log('Keep this terminal open. Press Ctrl+C to stop.');
  if(process.argv.includes('--open'))openBrowser(url);
}

main().catch(error=>{
  console.error(error.code==='EADDRINUSE'?
    'Port '+error.port+' is in use. Stop the existing service or set PORT to another local port.':
    error.message);
  process.exitCode=1;
});

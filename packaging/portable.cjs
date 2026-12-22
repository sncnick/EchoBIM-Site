'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync,spawn}=require('node:child_process');
const {pipeline}=require('node:stream/promises');
const {createHash}=require('node:crypto');
const {createGzip}=require('node:zlib');
const {once}=require('node:events');
const {version}=require('../package.json');

const root=path.resolve(__dirname,'..');
const arch=process.argv[2];
if (!['arm64','amd64'].includes(arch)) throw Error('Choose arm64 or amd64.');
const image='echobim-site-portable:'+version+'-'+arch;
const run=(cmd,args,cwd=root)=>execFileSync(cmd,args,{cwd,stdio:'inherit'});
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const docker=args=>run('docker',args);

async function pack() {
  docker(['buildx','build','--platform','linux/'+arch,'--network=none','--load','-t',image,'.']);
  docker(['run','--rm','--network','none','--read-only','--tmpfs','/tmp','--platform','linux/'+arch,
    '--mount','type=bind,source='+path.join(root,'tests')+',target=/app/tests,readonly',
    image,'node','--test','tests/*.test.cjs']);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'echobim-package-'));
  const folder='EchoBIM Site';
  const dir=path.join(tmp,folder);
  const out=name=>path.join(dir,name);
  const dist=path.join(root,'dist');
  const stem='EchoBIM-Site-'+version+'-Docker-Portable-'+arch;
  fs.mkdirSync(dist,{recursive:true});
  try {
    fs.mkdirSync(dir);
    for (const name of ['tiles','empty']) {
      fs.mkdirSync(out(name));
      fs.writeFileSync(out(name+'/.keep'),'');
    }
    // A distribution has its own Compose identity and no build context.
    const compose=read('compose.yaml')
      .replace(/^name: echobim-site$/m,'name: echobim-site-portable')
      .replace(/^    image: .*$/m,'    image: '+image+'\n    platform: linux/'+arch)
      .replace(/    build:\n(?:      .*\n)+/,'');
    if (!compose.includes('127.0.0.1:${SITE_PORT:-47381}:4318') || compose.includes('build:') ||
        !compose.startsWith('name: echobim-site-portable\n')) throw Error('Check portable Compose configuration.');
    fs.writeFileSync(out('compose.yaml'),compose);
    for (const name of ['LICENSE','THIRD_PARTY.md','licenses']) {
      fs.cpSync(path.join(root,name),out(name),{recursive:true,filter:file=>!file.endsWith('.DS_Store')});
    }
    for (const name of ['QUICK-START.md','Start EchoBIM Site.command','Start EchoBIM Site.cmd']) {
      const contents=read('packaging/'+name);
      fs.writeFileSync(out(name),name.endsWith('.cmd')?contents.replace(/\r?\n/g,'\r\n'):contents);
    }
    fs.chmodSync(out('Start EchoBIM Site.command'),0o755);
    const help=read('README.md').split('## Use the viewer')[1].split('## Development')[0];
    fs.writeFileSync(out('README.md'),'# EchoBIM Site '+version+' · Linux '+arch+
      '\n\n[Start the portable edition](QUICK-START.md)\n\n## Use the viewer'+help+
      '\nSee [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY.md).\n');
    const file='echobim-site.tar.gz';
    const proc=spawn('docker',['image','save',image],{stdio:['ignore','pipe','inherit']});
    const [result]=await Promise.all([once(proc,'close'),
      pipeline(proc.stdout,createGzip({level:1}),fs.createWriteStream(out(file)))]);
    if (result[0]!==0) throw Error('Docker export failed.');
    const hash=createHash('sha256');
    for await (const chunk of fs.createReadStream(out(file))) hash.update(chunk);
    fs.writeFileSync(out('SHA256SUMS'),hash.digest('hex')+'  '+file+'\n');
    run('docker',['compose','config','--quiet'],dir);
    run('zip',['-Xqr','-n','.gz',stem+'.zip',folder],tmp);
    run('unzip',['-tq',stem+'.zip'],tmp);
    fs.copyFileSync(path.join(tmp,stem+'.zip'),path.join(dist,stem+'.zip'));
    console.log(path.join(dist,stem+'.zip'));
  } finally {
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
pack().catch(error=>{console.error(error);process.exitCode=1;});

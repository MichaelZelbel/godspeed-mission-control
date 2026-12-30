// The run's stage gets what the freeze will write: version 2.0.9 and the shared installer v2.21.
import fs from 'node:fs';
const f=process.argv[2],s=JSON.parse(fs.readFileSync(f,'utf8')),kit='42c25fa5019a1e37ee518be89b511cf06f1bcf92';
s.version='2.0.9';s.kitBootstrap={unixEngineCommit:kit,windowsBootstrapCommit:kit};
fs.writeFileSync(f,JSON.stringify(s,null,2)+'\n');console.log(fs.readFileSync(f,'utf8'));

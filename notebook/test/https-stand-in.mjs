// A LOCAL HTTPS STAND-IN FOR TESTS: a server on 127.0.0.1 with a certificate made here, in plain Node,
// for this run only, so a test can serve invented files over HTTPS without a real site, a tool such as
// openssl, or a key kept in the repository. The certificate names 127.0.0.1 and localhost and is its
// own authority; a test hands its PEM text to the program under test, never to the system.
import https from 'node:https';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';

// The few pieces of DER (the binary form of a certificate) a self-signed certificate needs.
function der(tag,content){
 const length=content.length;let head;
 if(length<128)head=Buffer.from([length]);
 else{let hex=length.toString(16);if(hex.length%2)hex='0'+hex;const bytes=Buffer.from(hex,'hex');head=Buffer.concat([Buffer.from([0x80|bytes.length]),bytes]);}
 return Buffer.concat([Buffer.from([tag]),head,content]);
}
const seq=(...parts)=>der(0x30,Buffer.concat(parts));
const set=(...parts)=>der(0x31,Buffer.concat(parts));
const integer=bytes=>der(0x02,bytes[0]&0x80?Buffer.concat([Buffer.from([0]),bytes]):bytes);
function oid(text){
 const parts=text.split('.').map(Number),bytes=[40*parts[0]+parts[1]];
 for(const n of parts.slice(2)){const out=[n&0x7f];let rest=Math.floor(n/128);while(rest){out.unshift((rest&0x7f)|0x80);rest=Math.floor(rest/128);}bytes.push(...out);}
 return der(0x06,Buffer.from(bytes));
}
const utf8=text=>der(0x0c,Buffer.from(text,'utf8'));
const time=date=>der(0x17,Buffer.from(date.toISOString().replace(/[-:T]/g,'').slice(2,14)+'Z'));
const octets=bytes=>der(0x04,bytes);
const bits=bytes=>der(0x03,Buffer.concat([Buffer.from([0]),bytes]));
const ECDSA_SHA256=seq(oid('1.2.840.10045.4.3.2'));

// {key, cert}: PEM texts of a new P-256 key and a certificate for 127.0.0.1 and localhost, valid from a
// day ago for thirty days on the real clock (TLS checks the real clock, whatever a test's own clock says).
export function selfSigned(){
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'P-256'});
 const name=seq(set(seq(oid('2.5.4.3'),utf8('Godspeed test stand-in'))));
 const now=Date.now();
 const altNames=seq(der(0x87,Buffer.from([127,0,0,1])),der(0x82,Buffer.from('localhost')));
 const extensions=der(0xa3,seq(
  seq(oid('2.5.29.19'),der(0x01,Buffer.from([0xff])),octets(seq(der(0x01,Buffer.from([0xff]))))),
  seq(oid('2.5.29.17'),octets(altNames)),
 ));
 const tbs=seq(der(0xa0,integer(Buffer.from([2]))),integer(randomBytes(12)),ECDSA_SHA256,name,seq(time(new Date(now-86400000)),time(new Date(now+30*86400000))),name,publicKey.export({type:'spki',format:'der'}),extensions);
 const certificate=seq(tbs,ECDSA_SHA256,bits(sign('sha256',tbs,{key:privateKey,dsaEncoding:'der'})));
 const pem='-----BEGIN CERTIFICATE-----\n'+certificate.toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE-----\n';
 return {key:privateKey.export({type:'pkcs8',format:'pem'}),cert:pem};
}

// Starts the stand-in. handler(request, response) answers every request; returns {port, origin, ca,
// requests, close}: ca is the certificate to trust, requests every path asked for, in order.
export async function httpsStandIn(handler){
 const {key,cert}=selfSigned(),requests=[];
 const server=https.createServer({key,cert},(request,response)=>{requests.push(request.url);handler(request,response);});
 const sockets=new Set();server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port;
 return {port,origin:'https://127.0.0.1:'+port,ca:cert,requests,close:()=>new Promise(resolve=>{for(const socket of sockets)socket.destroy();server.close(()=>resolve());})};
}

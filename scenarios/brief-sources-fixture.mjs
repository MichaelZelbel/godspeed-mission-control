// The stand-in for the places a morning brief reads over HTTPS: calendar links and feeds. Shared by the
// brief scenarios. Everything here is invented and loopback only.
//
//   node brief-sources-fixture.mjs certs <tls folder>
//       makes a test authority and a certificate for localhost and 127.0.0.1 signed by it
//       (ca.pem, server.key, server.pem; needs the openssl command), good for one day.
//   node brief-sources-fixture.mjs serve <port> <out folder> <tls folder>
//       an HTTPS server on 127.0.0.1:<port> that answers from <out>/sources.json, read again on every
//       request so a scenario can change an answer while it runs:
//         {"/arbeit.ics": {"status": 200, "type": "text/calendar", "body": "BEGIN:VCALENDAR..."},
//          "/familie.ics": {"status": "drop"}}
//       "drop" closes the connection without an answer, a path the file does not name answers 404.
//       Each request is appended to <out>/sources-requests.jsonl as {"path", "status", "t"} (status
//       "drop" for a dropped one, t in epoch milliseconds), and <out>/sources-ready is written when
//       it listens.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';

export function makeCertificates(folder) {
  fs.mkdirSync(folder, { recursive: true });
  const at = (name) => path.join(folder, name);
  const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Godspeed scenario test authority',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
    '-keyout', at('ca.key'), '-out', at('ca.pem'));
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', at('server.key'), '-out', at('server.csr'));
  fs.writeFileSync(at('server.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
  openssl('x509', '-req', '-in', at('server.csr'), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial',
    '-days', '1', '-extfile', at('server.ext'), '-out', at('server.pem'));
  for (const name of ['ca.key', 'server.csr', 'server.ext', 'ca.srl']) fs.rmSync(at(name), { force: true });
}

export function serve(port, out, tls) {
  const server = https.createServer({
    key: fs.readFileSync(path.join(tls, 'server.key')),
    cert: fs.readFileSync(path.join(tls, 'server.pem')),
  }, (request, response) => {
    let sources = {};
    try { sources = JSON.parse(fs.readFileSync(path.join(out, 'sources.json'), 'utf8')); } catch { /* none yet: everything is 404 */ }
    const route = new URL(request.url, 'https://localhost').pathname;
    const answer = Object.hasOwn(sources, route) ? sources[route] : { status: 404, type: 'text/plain', body: 'Not found' };
    const note = (status) => {
      try { fs.appendFileSync(path.join(out, 'sources-requests.jsonl'), JSON.stringify({ path: route, status, t: Date.now() }) + '\n'); } catch { /* the log is evidence, not the answer */ }
    };
    if (answer.status === 'drop') {
      note('drop');
      request.socket.destroy();
      return;
    }
    note(answer.status);
    response.writeHead(Number(answer.status) || 200, { 'content-type': answer.type || 'text/plain' });
    response.end(String(answer.body ?? ''));
  });
  server.listen(port, '127.0.0.1', () => fs.writeFileSync(path.join(out, 'sources-ready'), 'ready\n'));
  return server;
}

if (process.argv[1]?.endsWith('brief-sources-fixture.mjs')) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'certs' && args.length === 1) makeCertificates(args[0]);
  else if (mode === 'serve' && args.length === 3 && Number.isInteger(Number(args[0])) && Number(args[0]) > 0) serve(Number(args[0]), args[1], args[2]);
  else {
    console.error('usage: node brief-sources-fixture.mjs certs <tls folder> | serve <port> <out folder> <tls folder>');
    process.exit(2);
  }
}

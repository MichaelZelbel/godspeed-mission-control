// The sources' stand-in of the brief scenarios: the calendar files and feeds a brief collects, served
// over HTTPS from loopback, with every answer named in a file the scenario can change while it runs.
//
//   node scenarios/brief-sources-fixture.mjs <port> <out folder> <certificate.pem> <key.pem>
//
// <out>/sources.json   {"<path>": {"status": 200, "type": "text/calendar", "body": "..."}}
//                      read again on every request. "status": "drop" closes the connection without
//                      an answer, as a server that is down does. A path it does not name answers 404.
// <out>/sources-requests.jsonl   one line a request: {"path", "status", "time", "t"} (status "drop" for a
//                      dropped one, time as an ISO moment, t in seconds since 1970)
// <out>/ready          written once it listens
//
// The certificate belongs to a test authority the scenario made for the run (the server trusts it
// through a compose file of the scenario's own); nothing here is a real address.
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';

const [port, out, certificate, key] = [Number(process.argv[2]), process.argv[3], process.argv[4], process.argv[5]];
if (!Number.isInteger(port) || port < 1 || !out || !certificate || !key) {
  throw Error('usage: node brief-sources-fixture.mjs <port> <out folder> <certificate.pem> <key.pem>');
}
const sourcesFile = path.join(out, 'sources.json');
const logFile = path.join(out, 'sources-requests.jsonl');
const readSources = () => {
  try {
    const sources = JSON.parse(fs.readFileSync(sourcesFile, 'utf8'));
    return sources && typeof sources === 'object' && !Array.isArray(sources) ? sources : {};
  } catch {
    return {};
  }
};
const log = (requestPath, status) => {
  const now = Date.now();
  fs.appendFileSync(logFile, JSON.stringify({ path: requestPath, status, time: new Date(now).toISOString(), t: now / 1000 }) + '\n');
};

const server = https.createServer({ cert: fs.readFileSync(certificate), key: fs.readFileSync(key) }, (request, response) => {
  const requestPath = new URL(request.url, 'https://localhost').pathname;
  const answer = readSources()[requestPath];
  if (answer && answer.status === 'drop') {
    log(requestPath, 'drop');
    request.socket.destroy();
    return;
  }
  const status = answer ? Number(answer.status) || 200 : 404;
  log(requestPath, status);
  response.writeHead(status, { 'content-type': (answer && answer.type) || 'text/plain' });
  response.end(answer ? String(answer.body ?? '') : 'not here');
});
server.on('tlsClientError', () => {});
server.listen(port, '127.0.0.1', () => fs.writeFileSync(path.join(out, 'ready'), String(port) + '\n'));

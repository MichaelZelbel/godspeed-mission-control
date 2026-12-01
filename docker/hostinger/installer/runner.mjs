// Disposable CI only: local certificates, synthetic keys and a local hostname.
import fs from 'node:fs';
import https from 'node:https';
import { Readable } from 'node:stream';
import { createInstaller } from './server.mjs';
const directory = process.env.GODSPEED_TEST_INSTALL_STATE;
const caFile = process.env.GODSPEED_TEST_INSTALL_CA;
if (!directory || !caFile || process.env.GITHUB_ACTIONS !== 'true') throw new Error('This helper is only for disposable GitHub runners');
fs.mkdirSync(directory, { recursive: true });
const hostnameFile = directory + '/hostname'; fs.writeFileSync(hostnameFile, 'localhost\n');
const fetcher = async (url, init) => {
  if (url !== 'https://localhost/api/auth/bootstrap') throw Error('Unrecognized fixture server');
  const ca = fs.readFileSync(caFile);
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: init.method, headers: init.headers, ca, rejectUnauthorized: true, signal: init.signal }, res => {
      const status = res.statusCode;
      const hasBody = status >= 200 && status < 300 && status !== 204 && status !== 205;
      try {
        const response = new Response(hasBody ? Readable.toWeb(res) : null, { status, headers: res.headers });
        if (!hasBody) res.destroy();
        resolve(response);
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(init.body);
  });
};
createInstaller({ directory: directory + '/jobs', origin: 'http://host.docker.internal:8794/godspeed-install', testing: true, hostnameFile, fetcher, allowedOrigins: ['http://localhost:8794'] }).server.listen(8794, '0.0.0.0');

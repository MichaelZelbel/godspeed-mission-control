export const IMAGE = 'ghcr.io/michaelzelbel/godspeed-mission-control@sha256:70a07e63bad57ee9cf114a86be3261db533191af28927453a81d5ea8fc330291';
export const CADDY = 'caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d';

// What the server's container may do: only what the image's start-up needs (fixing the ownership of the volume
// and dropping from root to the assistant's own account), and no new privileges after that. The same walls as
// docker/compose.yaml; notebook/test/container-walls.test.mjs keeps every file that starts this image the same.
export const WALLS = `    cap_drop: [ALL]
    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID, KILL]
    security_opt: ["no-new-privileges:true"]
`;

// Private per-installation configuration. No public or user-chosen setup key.
// Since 6 October 2026 the server makes its own setup code on first start (kept
// in its data volume) and hands it to the coordinator with the authenticated
// callback, so this file, which Hostinger fetches and keeps, carries none. An
// installation started before then still has its code written here.
export function composeFor(job, { origin, hostnameFile = '/etc/hostname', testing = false, coordinatorProxy, proxy = 'traefik' }) {
  for (const value of [job.id, job.callback, ...(job.bootstrap ? [job.bootstrap] : [])]) if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid installation credential');
  const endpoint = new URL(origin);
  if (endpoint.protocol !== 'https:' && !testing) throw new Error('Installation coordinator requires HTTPS');
  if (!/^[a-zA-Z0-9._:/-]+$/.test(hostnameFile)) throw new Error('Invalid hostname file');
  if (!['traefik', 'standalone'].includes(proxy)) throw new Error('Invalid HTTPS proxy');
  const hostnameCode = `const fs=require('fs');let h=fs.readFileSync('/run/godspeed-vps-hostname','utf8').trim();if(/^srv[0-9]+$/.test(h))h+='.hstgr.cloud';if(!/^srv[0-9]+\\.hstgr\\.cloud$/.test(h)${testing ? "&&h!=='localhost'" : ''})throw Error('Hostinger server address could not be detected');`;
  const callbackTarget = coordinatorProxy ? `h===${JSON.stringify(endpoint.hostname)}?${JSON.stringify("http://host.docker.internal:" + coordinatorProxy.split(":")[1] + endpoint.pathname + "/api/ready/" + job.id)}:${JSON.stringify(origin + "/api/ready/" + job.id)}` : JSON.stringify(origin + "/api/ready/" + job.id);
  const callbackCode = `${hostnameCode}async function ready(){for(let i=0;i<180;i++){try{const r=await fetch('http://127.0.0.1:47831/health',{signal:AbortSignal.timeout(3000)});if(r.ok){const c=await fetch(${callbackTarget},{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+process.env.GODSPEED_INSTALL_CALLBACK},body:JSON.stringify({hostname:h,setup:process.env.GODSPEED_ACCESS_TOKEN}),signal:AbortSignal.timeout(10000)});if(c.ok)return;}}catch{}await new Promise(r=>setTimeout(r,5000));}console.error('Automatic installation handoff could not reach the installation page');}ready();`;
  // The server's own setup code, made once on first start in its data volume
  // (the volume survives restarts and updates). $$ is a literal $ for Compose.
  const setupFile = '/opt/data/full-candidate/.install-setup-code';
  const setupScript = `if [ ! -s ${setupFile} ]; then (umask 077; node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' > ${setupFile}); fi; GODSPEED_ACCESS_TOKEN=$$(cat ${setupFile}); export GODSPEED_ACCESS_TOKEN; `;
  if (coordinatorProxy && !/^host\.docker\.internal:[0-9]{2,5}$/.test(coordinatorProxy)) throw new Error('Invalid coordinator proxy');
  // Hostinger template 1210 already owns 80/443 with a host-network Traefik.
  // Pass this server's TLS connection through it, including TLS-ALPN validation.
  // Its HTTP-01 resolver owns the HTTP challenge path, so Caddy uses TLS-ALPN.
  // A disposable test (testing) serves "localhost", which no public certificate authority will
  // sign, so Caddy uses its own local certificate there; a real server keeps ACME.
  const tls = proxy !== 'traefik' ? '' : testing ? " '  tls internal'" : " '  tls {' '    issuer acme {' '      disable_http_challenge' '    }' '  }'";
  const redirect = testing && proxy === 'traefik' ? " 'http://localhost {' '  redir https://localhost{uri} 308' '}'" : '';
  const caddy = lines => `printf '%s\\n' '{' '  admin off' '  log {' '    format filter {' '      request>uri regexp "/shared-file/.*" "/shared-file/-"' '    }' '  }' '}' "$$h {"${tls} ${lines} '}'${redirect} > /tmp/godspeed-Caddyfile; exec caddy run --adapter caddyfile --config /tmp/godspeed-Caddyfile`;
  const selfProxy = coordinatorProxy ? `if [ "$$h" = ${shellQuote(endpoint.hostname)} ]; then ${caddy(`'  handle /godspeed-install* {' '    reverse_proxy ${coordinatorProxy}' '  }' '  handle {' '    reverse_proxy godspeed:47831' '  }'`)}; fi; ` : '';
  const serve = proxy === 'traefik' ? caddy("'  reverse_proxy godspeed:47831'") : 'exec caddy reverse-proxy --from "$$h" --to godspeed:47831';
  const hostScript = `h=$$(cat /run/godspeed-vps-hostname | tr -d '\\r\\n'); printf '%s' "$$h" | grep -Eq '^srv[0-9]+(\\.hstgr\\.cloud)?$$${testing ? '|^localhost$$' : ''}' || { echo 'Hostinger server address could not be detected' >&2; exit 1; }; case "$$h" in *.hstgr.cloud${testing ? '|localhost' : ''}) ;; *) h="$$h.hstgr.cloud";; esac; ${selfProxy}${serve}`;
  const router = 'godspeed-' + job.id.slice(0, 12);
  const rule = 'HostSNIRegexp(`^srv[0-9]+\\.hstgr\\.cloud$$`)' + (testing ? ' || HostSNI(`localhost`)' : '');
  return `name: godspeed-${job.id.slice(0, 12)}
services:
  godspeed:
    image: ${IMAGE}
    restart: unless-stopped
    init: true
${WALLS}    environment:
${job.bootstrap ? `      GODSPEED_ACCESS_TOKEN: ${JSON.stringify(job.bootstrap)}\n` : ''}      GODSPEED_INSTALL_CALLBACK: ${JSON.stringify(job.callback)}
      GODSPEED_DEVICE: vps
      GODSPEED_COMPUTER: "off"
    entrypoint: ["/bin/sh", "-ec"]
    command:
      - ${JSON.stringify(`${job.bootstrap ? '' : setupScript}node -e ${shellQuote(callbackCode)} & exec /opt/godspeed/kit/docker/full-candidate/entrypoint.sh`)}
    volumes:
      - godspeed-data:/opt/data/full-candidate
      - ${hostnameFile}:/run/godspeed-vps-hostname:ro
    expose: ["47831"]
${testing || coordinatorProxy ? '    extra_hosts: ["host.docker.internal:host-gateway"]\n' : ''}    logging:
      driver: json-file
      options: {max-size: "10m", max-file: "3"}
  https:
    image: ${CADDY}
    restart: unless-stopped
    entrypoint: ["/bin/sh", "-ec"]
    command:
      - ${JSON.stringify(hostScript)}
${proxy === 'standalone' ? '    ports: ["80:80", "443:443"]' : `    expose: ${testing ? '["80", "443"]' : '["443"]'}
    labels:
      traefik.enable: "true"
      traefik.tcp.routers.${router}.rule: ${JSON.stringify(rule)}
      traefik.tcp.routers.${router}.entrypoints: websecure
      traefik.tcp.routers.${router}.tls.passthrough: "true"
      traefik.tcp.routers.${router}.service: ${router}
      traefik.tcp.services.${router}.loadbalancer.server.port: "443"${testing ? `
      traefik.http.routers.${router}.rule: "Host(\`localhost\`)"
      traefik.http.routers.${router}.entrypoints: web
      traefik.http.routers.${router}.service: ${router}
      traefik.http.services.${router}.loadbalancer.server.port: "80"` : ''}`}
${coordinatorProxy ? '    extra_hosts: ["host.docker.internal:host-gateway"]\n' : ''}    volumes:
      - godspeed-certificates:/data
      - godspeed-proxy-config:/config
      - ${hostnameFile}:/run/godspeed-vps-hostname:ro
    depends_on:
      godspeed: {condition: service_healthy}
    logging:
      driver: json-file
      options: {max-size: "10m", max-file: "3"}
volumes:
  godspeed-data: {}
  godspeed-certificates: {}
  godspeed-proxy-config: {}
`;
}
function shellQuote(value) { return "'" + value.replace(/'/g, "'\\''") + "'"; }

// The service between SignuDoc and the outside (systemd unit signudoc-edge, env /etc/signudoc-edge.env; installed by
// deploy/ibm/setup-sign-edge.sh, see SIGNING.md): the public signing pages (public-sign.mjs, EDGE_SIGN_PORT, default
// 3010) and the mail relay (mail-relay.mjs, EDGE_RELAY_PORT, default 3011). Both listen on 127.0.0.1 only.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMailRelay, mailRelayConfig } from './mail-relay.mjs';
import { createPublicSign, publicSignConfig } from './public-sign.mjs';

const port = (value, fallback, name) => {
  const n = Number(String(value || '').trim() || fallback);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${name} must be a port number.`);
  return n;
};
const listen = (server, p) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(p, '127.0.0.1', () => resolve(server)); });

// -> { sign, relay } listening servers. Both configurations are checked before either starts.
export async function startEdge(env = process.env, deps = {}) {
  const signCfg = publicSignConfig(env), relayCfg = mailRelayConfig(env);
  const signPort = port(env.EDGE_SIGN_PORT, 3010, 'EDGE_SIGN_PORT'), relayPort = port(env.EDGE_RELAY_PORT, 3011, 'EDGE_RELAY_PORT');
  // the relay first: the health check is on the public listener, so it answers only once both are up
  const relay = await listen(createMailRelay(relayCfg, deps), relayPort);
  const sign = await listen(createPublicSign(signCfg, deps), signPort);
  return { sign, relay };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startEdge().then(({ sign, relay }) => console.log(`Public signing pages on http://127.0.0.1:${sign.address().port}, mail relay on http://127.0.0.1:${relay.address().port}`))
    .catch((e) => { console.error('sign edge: ' + e.message); process.exit(1); });
}

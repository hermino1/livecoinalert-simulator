import {fork} from 'node:child_process';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {join, resolve} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';

import app from '../build/worker.mjs';
import {openSiteDatabase} from './sqlite.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const data = resolve(process.env.WALKER_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || join(root, 'runtime'));
const configured = name => {
 const value = process.env[name]?.trim();
 return value && !value.startsWith('REPLACE_') ? value : undefined;
};
const password = configured('WALKER_WEB_PASSWORD');
if (!password || password.length < 16) {
 throw new Error('Configure WALKER_WEB_PASSWORD com pelo menos 16 caracteres.');
}
const key = configured('HELIUS_API_KEY');
const jupiter = configured('JUPITER_API_KEY');
const gmgn = configured('GMGN_API_KEY');
const bubblemaps = configured('BUBBLEMAPS_API_KEY');
const bridge = randomBytes(32).toString('hex');
const researchToken = randomBytes(32).toString('hex');
const simulationToken = randomBytes(32).toString('hex');
const owner = 'operador@livecoinalert.local';
const expected = Buffer.from('Basic ' + Buffer.from('walker:' + password).toString('base64'));

mkdirSync(data, {recursive: true});
const siteDb = openSiteDatabase(join(data, 'web.sqlite'), join(root, 'migrations'));

const children = new Set();
let stopping = false;
function stop(code = 0) {
 if (stopping) return;
 stopping = true;
 for (const child of children) child.kill('SIGTERM');
 process.exitCode = code;
 process.exit(code);
}
process.once('SIGINT', () => stop());
process.once('SIGTERM', () => stop());

async function startWorker(file, variables) {
 const worker = fork(join(root, 'railway', file), [], {
  cwd: data,
  env: {
   ...process.env,
   WALKER_WEB_PASSWORD: '',
   ...variables,
   PORT: '0',
   WALKER_BIND_HOST: '127.0.0.1',
   HELIUS_API_KEY: key ?? '',
  },
  execArgv: [],
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
 });
 children.add(worker);
 return new Promise((ready, fail) => {
  const timeout = setTimeout(() => fail(new Error('Tempo de inicialização excedido: ' + file)), 15_000);
  worker.once('message', ({port}) => {
   clearTimeout(timeout);
   ready('http://127.0.0.1:' + port);
  });
  worker.once('error', fail);
  worker.once('exit', code => {
   clearTimeout(timeout);
   children.delete(worker);
   fail(new Error('Processo encerrado: ' + file));
   if (!stopping) stop(code || 1);
  });
 });
}

const researchOrigin = key && await startWorker('research-minute.cjs', {
 WALKER_RESEARCH_DB: join(data, 'research.sqlite'),
 WALKER_RESEARCH_TOKEN: researchToken,
 WALKER_SIMULATION_READ_TOKEN: simulationToken,
 GMGN_API_KEY: gmgn ?? '',
});
const monitorOrigin = await startWorker('monitor.cjs', {
 WALKER_DB: join(data, 'walker.sqlite'),
 WALKER_BRIDGE_TOKEN: bridge,
 WALKER_SIMULATION_READ_ORIGIN: researchOrigin ?? '',
 WALKER_SIMULATION_READ_TOKEN: simulationToken,
 WALKER_PUMP_MAP_ENABLED: bubblemaps ? '1' : '0',
 BUBBLEMAPS_API_KEY: bubblemaps ?? '',
 JUPITER_API_KEY: jupiter ?? '',
});

const env = {
 JUPITER_API_KEY: jupiter,
 RESEARCH_DB: siteDb,
 WALKER_RAILWAY_ORIGIN: monitorOrigin,
 WALKER_BRIDGE_TOKEN: bridge,
 WALKER_RESEARCH_ORIGIN: researchOrigin,
 WALKER_RESEARCH_TOKEN: researchToken,
 WALKER_PAPER_OWNER_EMAIL: owner,
};

function authenticated(value = '') {
 const bytes = Buffer.from(value);
 return bytes.length === expected.length && timingSafeEqual(bytes, expected);
}

async function readBody(request) {
 const maxBytes = 256 * 1024;
 const chunks = [];
 let size = 0;
 for await (const chunk of request) {
  size += chunk.byteLength;
  if (size > maxBytes) throw new RangeError('Corpo da requisição acima do limite.');
  chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}

async function serve(request) {
 if (request.url === '/health' && request.method === 'GET') {
  return Response.json({ok:true});
 }
 if (!authenticated(request.headers.authorization)) {
  return new Response('Entre como walker com a senha da instalação.', {
   status:401,
   headers:{'WWW-Authenticate':'Basic realm="LiveCoinAlert", charset="UTF-8"', 'Cache-Control':'no-store'},
  });
 }

 const host = request.headers.host;
 if (!host || !/^[a-z0-9.:\[\]-]+$/i.test(host) || !/^\/(?![\/\\])/.test(request.url)) {
  return new Response('Requisição inválida.', {status:400});
 }
 const protocol = request.headers['x-forwarded-proto'] === 'https' ? 'https:' : 'http:';
 const url = new URL(protocol + '//' + host + request.url);
 const headers = new Headers();
 for (const name of ['content-type', 'origin']) {
  if (request.headers[name]) headers.set(name, request.headers[name]);
 }
 headers.set('oai-authenticated-user-id', 'standalone-operator');
 headers.set('oai-authenticated-user-email', owner);

 const options = {method:request.method, headers};
 if (request.method !== 'GET' && request.method !== 'HEAD') options.body = await readBody(request);
 return app.fetch(new Request(url, options), env);
}

const server = createServer(async (request, response) => {
 try {
  const result = await serve(request);
  response.writeHead(result.status, Object.fromEntries(result.headers));
  if (result.body) Readable.fromWeb(result.body).on('error', () => response.destroy()).pipe(response);
  else response.end();
 } catch (error) {
  if (response.headersSent) { response.destroy(); return; }
  const status = error instanceof RangeError ? 413 : 500;
  response.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
  response.end(JSON.stringify({erro:status === 413 ? 'Requisição grande demais.' : 'Falha ao processar requisição.'}));
 }
});
server.once('error', error => {
 console.error('Falha ao abrir a porta do simulador.', error.code);
 stop(1);
});
server.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => {
 console.log('LiveCoinAlert ativo na porta', server.address().port);
});

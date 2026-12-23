// ロビーサーバー(Node)。Render などの無料枠にそのまま置ける。 PORT 環境変数で待ち受ける。
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { LobbyCore } from './core.js';

const port = Number(process.env.PORT || process.argv[2] || 8787);
const core = new LobbyCore();
const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end('kotowari lobby ok'); });
const wss = new WebSocketServer({ server, maxPayload: 20000 });
wss.on('connection', (ws) => {
  const id = core.connect((s) => { if (ws.readyState === 1) ws.send(s); });
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (d) => core.handle(id, d.toString()));
  ws.on('close', () => core.disconnect(id));
  ws.on('error', () => core.disconnect(id));
});
// 切れた接続を掃除(30秒ごと)。同時に、無料枠のサーバーが眠らないよう通信を保つ。
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 30000);
server.listen(port, () => console.log('lobby on', port));

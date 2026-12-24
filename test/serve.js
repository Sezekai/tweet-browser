// The stand-in X on <port>, and a small control address on <port>+1.
const F = require('./fakex'), http = require('http'); const port = Number(process.argv[2]);
F.start(port).then(({ state }) => http.createServer((q, r) => { const [, k, v] = q.url.split('/'); if (k === 'limit') state.limit = v === '1'; if (k === 'refuse') state.refuse = v === '1'; if (k === 'slow') state.slow = +v; r.end(JSON.stringify({ likes: [...state.likes], hits: state.hits, pages: state.pages })); }).listen(port + 1, '127.0.0.1'));

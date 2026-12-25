// Serves the web client and bridges browser WebSockets to the C server over TCP.
// Usage: node server.js [tcp_server_port]
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const WebSocket = require('ws');

const WEB_PORT = Number(process.env.PORT) || 8080;
const TCP_HOST = process.env.TCP_HOST || '127.0.0.1';
const TCP_PORT = process.argv.length >= 3 ? Number(process.argv[2]) : 2000;

if (!Number.isInteger(TCP_PORT) || TCP_PORT < 1 || TCP_PORT > 65535) {
    console.error(`[ERROR] Invalid port: ${process.argv[2]}`);
    console.error('Usage: node server.js [tcp_server_port]');
    process.exit(1);
}

// Only what the page needs is public, never the whole folder
const PUBLIC = /^\/(index\.html|favicon\.svg|(app|assets|images)\/[\w./-]+)$/;
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png',
};

const web = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const name = url === '/' ? '/index.html' : url;
    if (name === '/env.js') {
        // The page served from here talks to this bridge, whatever env.js holds for the deployment
        res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache' }).end('window.__NETRIDE_CONFIG__ = { WS_URL: "" };\n');
        return;
    }
    if (!PUBLIC.test(name) || name.includes('..')) {
        res.writeHead(404).end('Not found');
        return;
    }
    const file = fs.createReadStream(path.join(__dirname, name));
    file.on('open', () => {
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        file.pipe(res);
    });
    file.on('error', () => res.writeHead(404).end('Not found'));
});

const wss = new WebSocket.Server({ server: web, maxPayload: 1024 });

const framing = import('./app/frames.mjs'); // shared with the browser

wss.on('connection', async (ws) => {
    console.log('[WS] Browser client connected');
    const tcp = net.connect(TCP_PORT, TCP_HOST, () => console.log('[TCP] Connected to C server'));
    // Only the action is logged: the payload can carry a password
    ws.on('message', (data) => {
        console.log(`[WS -> TCP] ${data.toString('latin1', 3, 15).trim()}`);
        tcp.write(data);
    });
    ws.on('error', (err) => console.error('[WS] Error:', err.message));
    ws.on('close', () => {
        console.log('[WS] Browser client disconnected');
        tcp.destroy();
    });

    tcp.on('error', (err) => console.error('[TCP] Error:', err.message));
    tcp.on('close', () => {
        console.log('[TCP] Connection closed');
        ws.close();
    });

    const { FrameReader } = await framing;
    const reader = new FrameReader();

    // TCP may join or split messages; the browser always gets them one by one
    tcp.on('data', (chunk) => {
        for (const frame of reader.push(chunk.toString('latin1'))) {
            if (ws.readyState === WebSocket.OPEN) ws.send(frame);
        }
    });
});

web.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `[ERROR] Port ${WEB_PORT} is already in use` : err);
    process.exit(1);
});
web.listen(WEB_PORT, () => {
    console.log(`[WEB] http://localhost:${WEB_PORT}`);
    console.log(`[INFO] Bridging WebSocket <-> ${TCP_HOST}:${TCP_PORT}`);
});

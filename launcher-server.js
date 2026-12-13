const fs = require('fs');
const http = require('http');
const path = require('path');

const publicFiles = new Map([
  ['/', { path: path.join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/index.html', { path: path.join(__dirname, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/images/wisdom-sun-logo.png', {
    path: path.join(__dirname, 'Image', 'wisdom-sun-logo.png'),
    type: 'image/png'
  }]
]);

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.writeHead(405).end();
    return;
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  const file = publicFiles.get(pathname);
  if (!file) {
    res.writeHead(404).end('Not Found');
    return;
  }

  fs.stat(file.path, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Length': stats.size,
      'Content-Type': file.type,
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file.path).pipe(res);
  });
});

const port = Number(process.env.PORT) || 8090;
server.listen(port, '127.0.0.1', () => {
  console.log(`Workspace WS berjalan di http://127.0.0.1:${port}`);
});

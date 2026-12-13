const fs = require('fs');
const http = require('http');
const path = require('path');

const publicDirectory = path.join(__dirname, 'public');
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png'
};

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.writeHead(405).end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  const filePath = path.resolve(publicDirectory, `.${pathname}`);
  if (filePath !== publicDirectory && !filePath.startsWith(publicDirectory + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const requestedFile = filePath === publicDirectory || pathname.endsWith('/')
    ? path.join(filePath, 'index.html')
    : filePath;

  fs.stat(requestedFile, (error, stats) => {
    if (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500).end(error.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
      return;
    }
    if (!stats.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }

    res.writeHead(200, {
      'Content-Length': stats.size,
      'Content-Type': contentTypes[path.extname(requestedFile).toLowerCase()] || 'application/octet-stream'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(requestedFile);
    stream.on('error', (streamError) => {
      if (res.headersSent) {
        res.destroy(streamError);
        return;
      }
      res.writeHead(streamError.code === 'ENOENT' ? 404 : 500)
        .end(streamError.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
    });
    stream.pipe(res);
  });
});

const port = Number(process.env.PORT) || 8080;
server.listen(port, () => {
  console.log(`POS frontend berjalan di http://localhost:${port}`);
});

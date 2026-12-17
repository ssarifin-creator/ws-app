const fs = require('fs');
const http = require('http');
const path = require('path');

const publicDirectory = path.join(__dirname, 'public');
const additionalFiles = new Map([
  ['/product/master-product.js', path.join(__dirname, 'master', 'product', 'master-product.js')],
  ['/supplier/master-supplier.js', path.join(__dirname, 'master', 'supplier', 'master-supplier.js')],
  ['/uom/master-uom.js', path.join(__dirname, 'master', 'uom', 'master-uom.js')],
  ['/transaksi/pembelian/pembelian.js', path.join(__dirname, 'transaksi', 'pembelian', 'pembelian.js')]
]);
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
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
  const requestedFile = additionalFiles.get(pathname) || (filePath === publicDirectory || pathname.endsWith('/')
    ? path.join(filePath, 'index.html')
    : filePath);

  fs.stat(requestedFile, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Length': stats.size,
      'Content-Type': contentTypes[path.extname(requestedFile).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(requestedFile).pipe(res);
  });
});

const port = Number(process.env.PORT) || 8081;
server.listen(port, () => console.log(`WS Distribusi frontend berjalan di http://localhost:${port}`));

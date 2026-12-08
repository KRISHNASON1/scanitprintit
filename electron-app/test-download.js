const https = require('https');
const http = require('http');
const fs = require('fs');

function downloadFile(url, destPath, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const doRequest = (currentUrl, redirectsLeft) => {
      console.log('Requesting:', currentUrl);
      const client = currentUrl.startsWith('https') ? https : http;
      client.get(currentUrl, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
          let redirectUrl = res.headers.location;
          if (redirectUrl.startsWith('/')) {
            const parsed = new URL(currentUrl);
            redirectUrl = `${parsed.protocol}//${parsed.host}${redirectUrl}`;
          }
          doRequest(redirectUrl, redirectsLeft - 1);
          return;
        }
        if (res.statusCode !== 200) return reject(new Error(`Download failed: HTTP ${res.statusCode}`));
        const stream = fs.createWriteStream(destPath);
        res.pipe(stream);
        stream.on('finish', () => { stream.close(); resolve(); });
        stream.on('error', reject);
      }).on('error', reject);
    };
    doRequest(url, maxRedirects);
  });
}

(async () => {
  // Let's grab an actual cloudinary url from the DB or backend.
  // Actually, I can just upload a PDF to Cloudinary or use a dummy URL.
  // Let's use a known redirect URL.
  await downloadFile('http://github.com', 'test.pdf');
  const size = fs.statSync('test.pdf').size;
  console.log('Downloaded size:', size);
  const headerBuf = Buffer.alloc(5);
  const fd = fs.openSync('test.pdf', 'r');
  fs.readSync(fd, headerBuf, 0, 5, 0);
  fs.closeSync(fd);
  console.log('Header:', headerBuf.toString('ascii', 0, 4));
})();

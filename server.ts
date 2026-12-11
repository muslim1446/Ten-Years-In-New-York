import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PORT || 3000);
const PDF_PATH = path.resolve(process.cwd(), 'books/compiled/ten-years-in-new-york.pdf');
const DOWNLOAD_FILENAME = 'Ten-Years-in-New-York-Alex.pdf';

async function startServer() {
  const app = express();

  app.get('/api/download', (_req, res) => {
    if (!fs.existsSync(PDF_PATH)) {
      res.status(404).send('Compiled book PDF not found.');
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${DOWNLOAD_FILENAME}"`);
    res.sendFile(PDF_PATH);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error(err);
  process.exit(1);
});

import { createApp } from './app.js';

const e = process.env;
const { server, close } = createApp({
  dataDir: e.DATA_DIR || './data',
  publicUrl: e.PUBLIC_URL || '',
  contract: (e.CONTRACT || '').trim(),
  xUrl: (e.X_URL || '').trim(),
  clientIpHeader: (e.CLIENT_IP_HEADER || '').trim(),
});
const port = Number(e.PORT || 3000);
server.listen(port, () => console.log(`One Chair is open on port ${port}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { await close(); process.exit(0); });

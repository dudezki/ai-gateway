// Local server: `npm start` (reads .env). Fails at start if required settings are missing.
import { createServer } from 'node:http';
import { config, secrets } from './config.ts';
import { closeDb } from './db.ts';
import { handle } from './app.ts';
import { ensureBootstrapProvider } from './providers/store.ts';

secrets();
await ensureBootstrapProvider().catch((error) => console.error('Bootstrap provider skipped:', error.message));
const host = process.env.HOST ?? '127.0.0.1';
const server = createServer((req, res) => { void handle(req, res); });
// Long generations stream for minutes; Node's default request timeout would cut them off.
server.requestTimeout = 0;
server.listen(config.port, host, () => console.log(`AI gateway on http://${host}:${config.port}`));

const stop = () => server.close(() => void closeDb().then(() => process.exit(0)));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

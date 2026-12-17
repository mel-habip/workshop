// Imported first by index.js so .env is in process.env before db.js reads DATA_DIR.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env'));
} catch {
  // No .env file: rely on the real environment.
}

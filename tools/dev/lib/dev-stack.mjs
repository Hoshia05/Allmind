// An isolated copy of the dev stack (tools/dev/up.sh) for a test that changes server state, so it never writes into
// the .dev/ folder that smoke.mjs and other sessions use. Each name gets its own folder (.dev-<name>/, git-ignored):
// media is generated once (fixtures.sh) and kept; the server state and config.json (so the ports apply) are rebuilt on every start.
// Ports default to the usual ones; set ALLMIND_URL / MOCK_OBS_PORT / MOCK_CDP_PORT / MOCK_CHZZK_PORT to run beside another stack.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const STATE = ['data', 'rec', 'drive', 'updates', 'obs-logs', 'config.json'];

export function isolatedStack(name, { port = 8080 } = {}) {
  const dir = path.join(ROOT, `.dev-${name}`);
  return {
    dir,
    baseUrl: `http://127.0.0.1:${port}`,
    env: { ...process.env, ALLMIND_DEV_DIR: dir, ALLMIND_DEV_PORT: String(port) },
    wipeState() { for (const d of STATE) fs.rmSync(path.join(dir, d), { recursive: true, force: true }); },
  };
}

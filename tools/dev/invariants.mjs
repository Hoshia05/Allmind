// Passive repo-level invariant checks run automatically by tools/dev/smoke.mjs.
import fs from 'node:fs';
import path from 'node:path';

const IMPORT_RE = /(?:^|\s)(?:import\s[^'"`]*?from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)['"`]([^'"`]+)['"`]/g;
const NODE_BUILTIN = /^(?:node:|(?:fs|child_process|path)(?:\/|$))/;
const SECRET_RE = /(?:GOCSPX-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|1\/\/[0-9A-Za-z_-]{20,}|(?:refresh_token|client_secret|clientSecret|stream_key|streamKey)\s*[:=]\s*['"`][A-Za-z0-9_.\-/+=]{8,}['"`])/;

function walk(dir, exts, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, exts, out); }
    else if (exts.includes(path.extname(e.name))) out.push(p);
  }
  return out;
}

export function checkInvariants(root) {
  const rel = (f) => path.relative(root, f).split(path.sep).join('/');
  const out = [];

  // 1. Version sync: package.json <-> src/server.js
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const srvLines = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8').split(/\r?\n/);
  const vIdx = srvLines.findIndex((l) => /^\s*(?:export\s+)?const\s+VERSION\s*=/.test(l));
  const srv = vIdx >= 0 ? srvLines[vIdx].match(/['"`]([^'"`]+)['"`]/)?.[1] : null;
  if (srv !== pkg) {
    out.push({
      file: 'src/server.js',
      line: vIdx >= 0 ? vIdx + 1 : 1,
      rule: `version mismatch: package.json (${pkg}) != src/server.js (${srv ?? 'missing'})`,
      fix: 'Update both package.json and src/server.js VERSION together per the release process instead of bypassing this check.',
    });
  }

  // 2. Boundary check: public/ must not import src/ or Node built-ins
  for (const f of walk(path.join(root, 'public'), ['.js', '.mjs', '.html'])) {
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((l, i) => {
      if (/^\s*\/\//.test(l)) return;
      for (const m of l.matchAll(IMPORT_RE)) {
        const spec = m[1];
        const resolvesToSrc = spec.startsWith('.') && rel(path.resolve(path.dirname(f), spec)).startsWith('src/');
        if (NODE_BUILTIN.test(spec) || /(?:^|\/)src\//.test(spec) || resolvesToSrc) {
          out.push({
            file: rel(f),
            line: i + 1,
            rule: `public/ must not import Node built-ins or src/ (${spec})`,
            fix: 'Keep browser code in public/ free of Node/server imports; expose data via HTTP/SSE in src/ instead of bypassing this check.',
          });
        }
      }
    });
  }

  // 3. No hardcoded secret / refresh_token literals in src/ or public/
  for (const sub of ['src', 'public']) {
    for (const f of walk(path.join(root, sub), ['.js', '.mjs', '.html', '.json'])) {
      fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((l, i) => {
        if (SECRET_RE.test(l)) {
          out.push({
            file: rel(f),
            line: i + 1,
            rule: 'possible hardcoded secret or forbidden token literal',
            fix: 'Remove hardcoded credentials/refresh tokens/stream keys and load them at runtime from config/env instead of bypassing this check.',
          });
        }
      });
    }
  }

  return out;
}

export function formatInvariantErrors(violations) {
  return violations.map((v) => `  ${v.file}:${v.line} — ${v.rule}\n    Fix: ${v.fix}`).join('\n');
}

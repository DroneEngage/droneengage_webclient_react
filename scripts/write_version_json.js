// Writes build/version.json after `npm run build` (runs as the postbuild
// step). Deploy playbooks and /version.json probes read it to name the
// exact served commit.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const packageJson = require('../package.json');

const sha = execSync('git rev-parse HEAD').toString().trim();
const short_sha = execSync('git rev-parse --short HEAD').toString().trim();
const dirty = execSync('git status --porcelain').toString().trim() !== '';

const stamp = {
  sha,
  short_sha,
  dirty,
  build_number: packageJson.build_number,
  version: packageJson.version,
  built_at: new Date().toISOString(),
};

const out_path = path.join(__dirname, '..', 'build', 'version.json');
fs.writeFileSync(out_path, JSON.stringify(stamp, null, 2) + '\n');
console.log(`version.json: ${short_sha}${dirty ? ' dirty' : ''}`);

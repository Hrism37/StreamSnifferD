// 汇总 electron-builder 产物并写入 SHA256SUMS-<platform>.txt（跨平台，纯 Node）。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'release';
const label = process.argv[3] ?? process.platform;
const extensions = ['.exe', '.dmg', '.zip', '.AppImage', '.deb'];
const files = readdirSync(dir)
  .filter((name) => extensions.some((ext) => name.endsWith(ext)))
  .filter((name) => !name.endsWith('.blockmap'))
  .sort();
if (files.length === 0) {
  console.error(`no release artifacts found in ${dir}`);
  process.exit(1);
}
const lines = files.map((name) => {
  const digest = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
  return `${digest}  ${name}`;
});
const out = join(dir, `SHA256SUMS-${label}.txt`);
writeFileSync(out, `${lines.join('\n')}\n`);
console.log(`wrote ${out} (${files.length} files)`);

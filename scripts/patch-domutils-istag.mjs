// css-select 5 / cheerio-select 2 still read isTag from domutils.
// domutils 4.1.2 (the patched release) moved isTag to domhandler, so restore the export after install.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(process.cwd(), 'node_modules', 'domutils');
const pkgPath = join(root, 'package.json');
const indexPath = join(root, 'dist', 'index.js');
const marker = 'export { isTag } from "domhandler";';

if (!existsSync(pkgPath) || !existsSync(indexPath)) {
  process.exit(0);
}

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
if (pkg.version !== '4.1.2') {
  console.error(`patch-domutils-istag: expected domutils 4.1.2, found ${pkg.version}`);
  process.exit(1);
}

const src = readFileSync(indexPath, 'utf8');
if (!src.includes(marker)) {
  writeFileSync(indexPath, `${src.trimEnd()}\n${marker}\n`);
}

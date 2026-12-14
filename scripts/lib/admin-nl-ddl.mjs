/** Latest public.admin_nl_* identity signatures from ordered migration text, ignoring function bodies. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function outsideBodies(sql) {
  return sql.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, '');
}

function identityArgs(raw) {
  return raw.split(',').map((part) => part.trim().replace(/\s+default\b[\s\S]*$/i, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ');
}

export function adminNlIdentityFromDdl(dir, files) {
  const sigs = new Map();
  const re = /\b(create(?:\s+or\s+replace)?|drop)\s+function(?:\s+if\s+exists)?\s+public\.(admin_nl_\w+)\s*\(([^)]*)\)/gi;
  for (const file of files) {
    const text = outsideBodies(readFileSync(join(dir, file), 'utf8'));
    for (const m of text.matchAll(re)) {
      const id = `${m[2]}(${identityArgs(m[3])})`;
      if (m[1].toLowerCase() === 'drop') sigs.delete(id);
      else sigs.set(id, id);
    }
  }
  return [...sigs.keys()].sort();
}

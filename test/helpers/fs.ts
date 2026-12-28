import fs from 'node:fs';
import path from 'node:path';

export function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

export function writeJson(filePath: string, obj: unknown): void {
  writeFile(filePath, JSON.stringify(obj));
}

export function writeJsonl(filePath: string, rows: unknown[]): void {
  const content =
    rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
  writeFile(filePath, content);
}

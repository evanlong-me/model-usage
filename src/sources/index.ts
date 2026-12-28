/**
 * Auto-discovery for data sources.
 *
 * To add a new source, create either a single file (`src/sources/mytool.ts`)
 * or a directory entry (`src/sources/mytool/index.ts`) that exports an object
 * matching the Source interface:
 *
 *   {
 *     name: 'mytool',
 *     isAvailable(): boolean,
 *     readSessions(): Promise<UsageResult>,
 *     getProjects(): Promise<ProjectsResult>
 *   }
 *
 * Sources are auto-detected from the filesystem — no configuration needed.
 */
import fs from 'fs';
import path from 'path';
import type { Source, SourceInfo } from '../types';

let _sources: SourceInfo[] | null = null;

interface SourceCandidate {
  filePath: string;
  fallbackName: string;
  label: string;
}

/** Discover all source files and source directories in this directory. Cached after first call. */
export function discoverSources(): SourceInfo[] {
  if (_sources) return _sources;

  const sourcesDir = __dirname;
  let entries: fs.Dirent[];
  try {
    entries = fs
      .readdirSync(sourcesDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    console.error(`discoverSources: readdir error:`, (err as Error).message);
    _sources = [];
    return _sources;
  }

  const candidates: SourceCandidate[] = [];
  for (const entry of entries) {
    if (entry.isFile()) {
      if (!entry.name.endsWith('.js')) continue; // compiled JS
      if (entry.name === 'index.js' || entry.name === 'common.js') continue;
      candidates.push({
        filePath: path.join(sourcesDir, entry.name),
        fallbackName: path.basename(entry.name, '.js'),
        label: entry.name,
      });
    } else if (entry.isDirectory()) {
      const indexPath = path.join(sourcesDir, entry.name, 'index.js');
      if (fs.existsSync(indexPath)) {
        candidates.push({
          filePath: indexPath,
          fallbackName: entry.name,
          label: `${entry.name}/index.js`,
        });
      }
    }
  }

  _sources = [];
  const seenNames = new Set<string>();

  for (const candidate of candidates) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(candidate.filePath) as Record<string, unknown>;

      if (
        typeof mod.isAvailable === 'function' &&
        typeof mod.readSessions === 'function' &&
        typeof mod.getProjects === 'function'
      ) {
        const name = (typeof mod.name === 'string' ? mod.name : candidate.fallbackName) as string;
        const normalizedName = name.toLowerCase();
        if (seenNames.has(normalizedName)) continue;
        seenNames.add(normalizedName);

        let available = false;
        try {
          available = (mod.isAvailable as () => boolean)();
        } catch {
          // source availability check may throw
        }

        _sources.push({ name, source: mod as unknown as Source, available });
      }
    } catch (err) {
      console.error(`Failed to load source ${candidate.label}:`, (err as Error).message);
    }
  }

  return _sources;
}

/** Get only available sources (those with existing data). */
export function getAvailableSources(): { name: string; source: Source }[] {
  return discoverSources()
    .filter((s) => s.available)
    .map(({ name, source }) => ({ name, source }));
}

/** Get specific sources by name. */
export function getSourcesByNames(names: string[]): SourceInfo[] {
  const all = discoverSources();
  const nameSet = new Set(names.map((n) => n.trim().toLowerCase()));
  return all.filter((s) => nameSet.has(s.name.toLowerCase()));
}

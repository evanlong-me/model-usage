/**
 * OpenCode legacy JSON storage tree reader (`storage/session/...` and `storage/message/...`).
 */
import path from 'path';
import fs from 'fs-extra';
import { collectFiles } from '../common';
import { buildMessageFromPayload } from './payload';
import type { Message } from '../../types';

export function hasLegacyStorage(dataDir: string): boolean {
  const storageDir = path.join(dataDir, 'storage');
  return (
    fs.pathExistsSync(path.join(storageDir, 'session')) ||
    fs.pathExistsSync(path.join(storageDir, 'message'))
  );
}

export async function readLegacyStorage(
  dataDir: string,
  seenMsgKeys: Set<string>,
  sessionDirs: Map<string, string | null>,
  messages: Message[],
): Promise<void> {
  const storageDir = path.join(dataDir, 'storage');
  if (!(await fs.pathExists(storageDir))) return;

  // 1. Load session directories from storage/session/<projectId>/ses_*.json and storage/session/info/ses_*.json
  const sessionFiles = await collectFiles(
    path.join(storageDir, 'session'),
    (entry) => entry.endsWith('.json'),
  );

  for (const fp of sessionFiles) {
    const base = path.basename(fp);
    if (!base.startsWith('ses_')) continue;
    try {
      const data = (await fs.readJson(fp)) as { id?: string; directory?: string };
      const sid = data.id || path.basename(fp, '.json');
      if (sid && data.directory && !sessionDirs.has(sid)) {
        sessionDirs.set(sid, data.directory);
      }
    } catch {
      // ignore malformed file
    }
  }

  // 2. Load messages from storage/message/<sid>/msg_*.json and storage/session/message/<sid>/*.json
  const messageRoots = [
    path.join(storageDir, 'message'),
    path.join(storageDir, 'session', 'message'),
  ];

  for (const root of messageRoots) {
    const msgFiles = (await collectFiles(root, (entry) => entry.endsWith('.json'))).sort();

    for (const fp of msgFiles) {
      try {
        const raw = (await fs.readJson(fp)) as Record<string, unknown>;
        const sid =
          (typeof raw.sessionID === 'string' && raw.sessionID) ||
          (typeof raw.session_id === 'string' && raw.session_id) ||
          path.basename(path.dirname(fp));
        const mid =
          (typeof raw.id === 'string' && raw.id) ||
          path.basename(fp, '.json');
        const key = `${sid}:${mid}`;
        if (seenMsgKeys.has(key)) continue;

        const metadata =
          raw.metadata && typeof raw.metadata === 'object'
            ? (raw.metadata as Record<string, unknown>)
            : undefined;
        const payload =
          raw.role === 'assistant'
            ? raw
            : metadata?.assistant && typeof metadata.assistant === 'object'
              ? (metadata.assistant as Record<string, unknown>)
              : null;

        if (!payload) continue;
        const msg = buildMessageFromPayload(
          payload,
          sessionDirs.get(sid),
          (raw.time_created as string | number | undefined) ?? undefined,
        );
        if (!msg) continue;

        seenMsgKeys.add(key);
        messages.push(msg);
      } catch {
        // ignore malformed file
      }
    }
  }
}

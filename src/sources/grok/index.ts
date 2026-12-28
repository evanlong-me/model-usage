/**
 * Grok CLI / Grok Build source adapter.
 *
 * Root: $GROK_HOME (defaults to ~/.grok)
 *
 * Supports three storage layouts:
 *   1. Grok Build 2.x: $GROK_HOME/agent-host/sessions/<session-id>/usage.json
 *   2. Grok Build 1.x/2.x: $GROK_HOME/sessions/<encoded-cwd>/<session-id>/updates.jsonl
 *      (+ optional summary.json and <encoded-cwd>/.cwd)
 *   3. Community Grok CLI: $GROK_HOME/grok.db (SQLite usage_events + sessions + workspaces)
 *
 * Note: Grok Build records inputTokens including cachedReadTokens and
 * cacheCreationTokens, outputTokens including reasoningTokens, and
 * costUsdTicks in units of 1e-10 USD.
 */
import path from 'path';
import fs from 'fs-extra';
import { expandHomePath, getHomeDir } from '../../util';
import { buildProjectsResult, buildUsageResult } from '../common';
import {
  discoverSessionDirs,
  readAgentHostSessions,
  readBuildSessionDirs,
} from './build-store';
import { readCommunitySqlite } from './sqlite-store';
import type { Message, ProjectsResult, Source, UsageResult } from '../../types';

export const name = 'grok';

function getGrokHome(): string {
  const override = process.env.GROK_HOME;
  if (override && override.trim()) return expandHomePath(override);
  return path.join(getHomeDir(), '.grok');
}

function getPaths(): { dbPath: string; sessionsDir: string; agentHostSessionsDir: string } {
  const home = getGrokHome();
  return {
    dbPath: path.join(home, 'grok.db'),
    sessionsDir: path.join(home, 'sessions'),
    agentHostSessionsDir: path.join(home, 'agent-host', 'sessions'),
  };
}

export function isAvailable(): boolean {
  const { dbPath, sessionsDir, agentHostSessionsDir } = getPaths();
  return (
    fs.pathExistsSync(dbPath) ||
    fs.pathExistsSync(sessionsDir) ||
    fs.pathExistsSync(agentHostSessionsDir)
  );
}

async function scanAllMessages(): Promise<Message[]> {
  const { dbPath, sessionsDir, agentHostSessionsDir } = getPaths();
  const messages: Message[] = [];
  const seenKeys = new Set<string>();
  const coveredSessionIds = new Set<string>();

  const sessionEntries = await discoverSessionDirs(sessionsDir);
  const metaBySessionId = new Map<string, { projectName: string | null; defaultModel: string | null }>();
  for (const entry of sessionEntries) {
    metaBySessionId.set(entry.sessionId, {
      projectName: entry.projectName,
      defaultModel: entry.defaultModel,
    });
  }

  await readAgentHostSessions(
    agentHostSessionsDir,
    metaBySessionId,
    coveredSessionIds,
    seenKeys,
    messages,
  );
  await readBuildSessionDirs(sessionEntries, coveredSessionIds, seenKeys, messages);

  try {
    readCommunitySqlite(dbPath, messages);
  } catch (err) {
    console.error(`grok: sqlite read error (${dbPath}):`, (err as Error).message);
  }

  return messages;
}

export async function readSessions(): Promise<UsageResult> {
  return buildUsageResult(await scanAllMessages());
}

export async function getProjects(): Promise<ProjectsResult> {
  return buildProjectsResult(await scanAllMessages());
}

const source: Source = { name, isAvailable, readSessions, getProjects };
export default source;

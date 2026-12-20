import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import type { Conversation } from '../src/platforms/types.js';

const dirs: string[] = [];

/** Pasta temporária removida ao fim de cada teste. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chat2md-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })));
});

/** Conversa fictícia para testes. */
export function fakeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'c_3f9a1b2e7d6c5b4a',
    url: 'https://example.invalid/app/3f9a1b2e7d6c5b4a',
    title: 'Plano de viagem',
    createdAt: '2026-12-10T17:02:00Z',
    messages: [
      { role: 'user', markdown: 'Pergunta de exemplo?' },
      { role: 'assistant', markdown: 'Resposta de **exemplo**.', model: 'modelo-ficticio' },
    ],
    ...overrides,
  };
}

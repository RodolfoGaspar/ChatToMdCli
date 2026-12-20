import type { Page } from 'playwright-core';
import type { Conversation, Extractor } from '../types.js';
import {
  ApiError,
  conversationPath,
  listSummaries,
  ORIGIN,
  organizationsPath,
  parseConversation,
  parseConversationId,
  pickOrganization,
  projectPath,
  toRef,
  type ApiGet,
} from './api.js';

const HOME = `${ORIGIN}/new`;

/** Garante que a aba está no claude.ai, para o fetch ir com os cookies da sessão. */
async function ensureOnSite(page: Page): Promise<void> {
  if (new URL(page.url() || 'about:blank', 'about:blank').origin !== ORIGIN) {
    await page.goto(HOME, { waitUntil: 'domcontentloaded' });
  }
}

/** Chama a API de dentro da página logada (mesma origem, cookies da sessão). */
export function pageGet(page: Page): ApiGet {
  return async (path) => {
    await ensureOnSite(page);
    const r = await page.evaluate(async (url) => {
      const res = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
      return { status: res.status, text: res.ok ? await res.text() : '' };
    }, path);
    if (r.status < 200 || r.status >= 300) throw new ApiError(r.status, path);
    try {
      return JSON.parse(r.text) as unknown;
    } catch {
      throw new Error(`resposta que não é JSON em ${path.split('?')[0]} (página de verificação do Cloudflare?)`);
    }
  };
}

/** Extrator do Claude. `makeGet` permite trocar o acesso à API nos testes. */
export function createClaudeExtractor(makeGet: (page: Page) => ApiGet = pageGet): Extractor {
  const orgs = new WeakMap<Page, string>();
  /** Nome dos projetos vistos na listagem, para não pedir um por um. */
  const projects = new Map<string, string>();
  /** updated_at da listagem, para o estado comparar com a próxima listagem. */
  const listed = new Map<string, string>();

  async function orgFor(page: Page): Promise<string> {
    let org = orgs.get(page);
    if (!org) {
      org = pickOrganization(await makeGet(page)(organizationsPath()));
      orgs.set(page, org);
    }
    return org;
  }

  async function projectName(get: ApiGet, org: string, uuid: string): Promise<string | undefined> {
    if (!projects.has(uuid)) {
      try {
        const p = (await get(projectPath(org, uuid))) as { name?: unknown };
        if (typeof p?.name === 'string' && p.name.trim()) projects.set(uuid, p.name.trim());
      } catch {
        return undefined; // sem o nome do projeto a conversa ainda é exportada
      }
    }
    return projects.get(uuid);
  }

  return {
    platform: 'claude',
    home: HOME,

    async isLoggedIn(page) {
      await ensureOnSite(page);
      try {
        await orgFor(page);
        return true;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return false;
        throw err;
      }
    },

    async *listConversations(page, limit, ctx) {
      const get = makeGet(page);
      const org = await orgFor(page);
      for await (const c of listSummaries(get, org, limit, ctx?.pause)) {
        const name = c.project?.name?.trim();
        const uuid = c.project_uuid ?? c.project?.uuid;
        if (uuid && name) projects.set(uuid, name);
        if (c.updated_at) listed.set(c.uuid, c.updated_at);
        yield toRef(c);
      }
    },

    async fetchConversation(page, ref): Promise<Conversation> {
      const id = parseConversationId(ref.id) ?? parseConversationId(ref.url);
      if (!id) throw new Error(`não é a URL de uma conversa do Claude: ${ref.url}`);
      const get = makeGet(page);
      const org = await orgFor(page);
      const raw = (await get(conversationPath(org, id))) as { project_uuid?: string | null };
      const project = raw?.project_uuid ? await projectName(get, org, raw.project_uuid) : undefined;
      return parseConversation(raw, { project, updatedAt: ref.updatedAt ?? listed.get(id) });
    },
  };
}

export const claude = createClaudeExtractor();

import type { Page } from 'playwright-core';
import type { Conversation, Extractor, Message } from '../types.js';
import { cleanTitle, parseConversation, parseConversationUrl, parseReport, parseSidebar } from './parse.js';
import { scrollUntilStable } from './scroll.js';
import {
  COMPLETED_DOCUMENT_CHIP,
  DOCUMENT_PANEL,
  PROMPT_BOX,
  REPORT_CONTENT,
  REPORT_PANEL,
  SELECTORS,
  SIDEBAR_COLLAPSED,
  SIDEBAR_LINKS,
  SIDEBAR_MENU_BUTTON,
  SIGN_IN_LINK,
} from './selectors.js';

const HOME = 'https://gemini.google.com/app';
const LOAD_TIMEOUT_MS = 30_000;
const TITLE_TIMEOUT_MS = 5_000;
const PANEL_TIMEOUT_MS = 15_000;
const SIDEBAR_MAX_MS = 10 * 60_000;

async function firstMatching(page: Page, selectors: readonly string[]): Promise<string | undefined> {
  for (const selector of selectors) {
    if ((await page.locator(selector).count()) > 0) return selector;
  }
  return undefined;
}

async function waitFor(page: Page, selector: string, timeout: number): Promise<boolean> {
  try {
    await page.locator(selector).first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

/** Abre a barra lateral, se estiver recolhida, e espera os links das conversas. */
async function openSidebar(page: Page): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await waitFor(page, SIDEBAR_LINKS, 5_000)) return true;
    const menu = page.locator(SIDEBAR_MENU_BUTTON).first();
    if ((await page.locator(SIDEBAR_COLLAPSED).count()) > 0 && (await menu.count()) > 0) {
      // O botão só aparece com o mouse em cima, então o clique vai direto no elemento.
      await menu.evaluate((el) => (el as HTMLElement).click());
    }
  }
  return waitFor(page, SIDEBAR_LINKS, 5_000);
}

async function countSidebar(page: Page): Promise<number> {
  const hrefs = await page
    .locator(SIDEBAR_LINKS)
    .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
  return new Set(hrefs.map((href) => parseConversationUrl(href)?.id).filter(Boolean)).size;
}

async function scrollSidebar(page: Page): Promise<void> {
  const links = page.locator(SIDEBAR_LINKS);
  if ((await links.count()) === 0) return;
  // Rola até o fim todos os ancestrais roláveis do último link.
  await links.last().evaluate((link) => {
    for (let el = link.parentElement; el; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
    }
  });
}

/** Carrega as mensagens antigas. Devolve true se o histórico ficou incompleto. */
async function loadHistory(page: Page): Promise<boolean> {
  const turns = (await firstMatching(page, SELECTORS.conversationTurn)) ?? SELECTORS.conversationTurn[0];
  const container = await firstMatching(page, SELECTORS.scrollContainer);
  if (!container) return true;
  const scroller = page.locator(container).first();

  const { timedOut } = await scrollUntilStable({
    count: () => page.locator(turns).count(),
    scroll: async () => {
      // Já no topo não há evento de rolagem, então desce um pouco antes de subir.
      await scroller.evaluate((el) => {
        el.scrollTop = 300;
      });
      await page.waitForTimeout(100);
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
    },
    sleep: (ms) => page.waitForTimeout(ms),
  });
  return timedOut;
}

/** HTML do painel do relatório, depois que ele para de mudar. */
async function readReportPanel(page: Page, previous: string): Promise<string> {
  const panel = page.locator(REPORT_PANEL).first();
  const deadline = Date.now() + PANEL_TIMEOUT_MS;
  let last = '';
  while (Date.now() < deadline) {
    const html = await panel.evaluate((el) => el.outerHTML);
    const filled = (await panel.locator(REPORT_CONTENT).count()) > 0;
    if (filled && html === last && html !== previous) return html;
    last = html;
    await page.waitForTimeout(500);
  }
  throw new Error('o relatório do Deep Research não terminou de carregar');
}

/** Abre cada documento da conversa no painel lateral e lê os que são relatórios. */
async function fetchReports(page: Page): Promise<Message[]> {
  const chips = page.locator(COMPLETED_DOCUMENT_CHIP);
  const reports: Message[] = [];
  let previous = '';
  for (let i = 0; i < (await chips.count()); i++) {
    const chip = chips.nth(i);
    const alreadyOpen = i === 0 && (await page.locator(DOCUMENT_PANEL).count()) > 0;
    if (!alreadyOpen) await chip.locator('.completed').first().click();
    if (!(await waitFor(page, DOCUMENT_PANEL, PANEL_TIMEOUT_MS))) {
      throw new Error('o painel do documento não abriu');
    }
    // Outros documentos (Canvas) usam o mesmo cartão, mas não são exportados.
    if (!(await waitFor(page, REPORT_PANEL, 2_000))) continue;
    previous = await readReportPanel(page, previous);
    reports.push(parseReport(previous));
  }
  return reports;
}

/** O título da aba chega depois das mensagens. */
async function waitForTitle(page: Page): Promise<void> {
  const deadline = Date.now() + TITLE_TIMEOUT_MS;
  while (cleanTitle(await page.title()) === undefined && Date.now() < deadline) {
    await page.waitForTimeout(250);
  }
}

export const gemini: Extractor = {
  platform: 'gemini',
  home: HOME,

  async isLoggedIn(page) {
    // Deslogado, o Gemini também mostra a caixa de digitação, com um link de login.
    if (!(await waitFor(page, PROMPT_BOX, LOAD_TIMEOUT_MS))) return false;
    if (new URL(page.url()).hostname !== 'gemini.google.com') return false;
    return (await page.locator(SIGN_IN_LINK).count()) === 0;
  },

  async *listConversations(page, limit) {
    if (!page.url().startsWith(HOME)) await page.goto(HOME, { waitUntil: 'domcontentloaded' });
    await waitFor(page, PROMPT_BOX, LOAD_TIMEOUT_MS);
    if (!(await openSidebar(page))) {
      throw new Error('nenhuma conversa na barra lateral: a conta está vazia ou o layout do Gemini mudou');
    }

    await scrollUntilStable({
      count: () => countSidebar(page),
      scroll: () => scrollSidebar(page),
      sleep: (ms) => page.waitForTimeout(ms),
      target: limit,
      maxMs: SIDEBAR_MAX_MS,
    });

    // A lista é lida inteira antes de devolver a primeira conversa: abrir uma
    // conversa usa a mesma aba e perderia a posição da barra lateral.
    yield* parseSidebar(await page.content()).slice(0, limit);
  },

  async fetchConversation(page, ref): Promise<Conversation> {
    const target = parseConversationUrl(ref.url);
    if (!target) throw new Error(`não é a URL de uma conversa do Gemini: ${ref.url}`);

    await page.goto(target.url, { waitUntil: 'domcontentloaded' });
    const opened = await waitFor(page, SELECTORS.conversationTurn.join(', '), LOAD_TIMEOUT_MS);
    if (new URL(page.url()).hostname === 'accounts.google.com') {
      throw new Error('sessão expirada: relogar com chat2md login');
    }
    if (!opened || !page.url().includes(target.id)) {
      throw new Error('a conversa não abriu (apagada, de outra conta ou o layout mudou)');
    }

    const truncated = await loadHistory(page);
    await waitForTitle(page);
    const { title, messages } = parseConversation(await page.content());
    messages.push(...(await fetchReports(page)));
    return { ...ref, ...target, title, messages, ...(truncated ? { truncated } : {}) };
  },
};

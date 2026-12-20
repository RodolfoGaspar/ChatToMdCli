/**
 * Seletores do Gemini, do mais específico para o mais genérico.
 * Adaptados do Obsidian AI Exporter (MIT), ver THIRD_PARTY_NOTICES.md.
 */
export const SELECTORS = {
  conversationTurn: ['.conversation-container', '[class*="conversation-container"]'],
  userQuery: ['user-query', '[class*="user-query"]'],
  queryTextLine: ['.query-text-line', 'p[class*="query-text-line"]'],
  modelResponse: ['model-response', '[class*="model-response"]'],
  modelResponseContent: [
    '.markdown.markdown-main-panel',
    '.markdown-main-panel',
    'message-content .markdown',
    '.model-response-text',
  ],
  scrollContainer: ['[data-test-id="chat-history-container"]', 'infinite-scroller'],
} as const;

/** Elementos da resposta que não fazem parte do texto final. */
export const NOISE = [
  // Marca do próprio Gemini para o que não entra no "copiar resposta".
  '.hide-from-message-actions',
  '.code-block-decoration',
  '.table-footer',
  '.cdk-visually-hidden',
  'model-thoughts',
  'elicitations',
];

/** Cartão na conversa que abre um documento (ou relatório) no painel lateral. */
export const DOCUMENT_CHIP = 'immersive-entry-chip';
export const COMPLETED_DOCUMENT_CHIP = `${DOCUMENT_CHIP}:has(.completed)`;
export const DOCUMENT_PANEL = 'immersive-panel > *';

export const REPORT_PANEL = 'deep-research-immersive-panel';
export const REPORT_CONTENT = '#extended-response-markdown-content';
export const REPORT_SOURCES = '.used-sources a[href]';

export const GENERATED_IMAGE = 'generated-image';

export const SIDEBAR_LINKS = 'a[href*="/app/"], a[href*="/gem/"]';
export const SIDEBAR_ITEM = '[data-test-id="conversation"]';
export const SIDEBAR_PIN = '.conversation-pin-icon';
/** Recolhida, a barra mantém os itens, mas sem os links. */
export const SIDEBAR_COLLAPSED = 'bard-sidenav.collapsed';
export const SIDEBAR_MENU_BUTTON = 'button[data-test-id="side-nav-sparkle-button"]';

export const PROMPT_BOX = 'rich-textarea [contenteditable="true"], [role="textbox"][contenteditable="true"]';
export const SIGN_IN_LINK = 'a[href*="accounts.google.com/ServiceLogin"]';

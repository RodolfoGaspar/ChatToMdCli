import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';

/** Elementos de interface que nunca fazem parte do conteúdo. */
const UI_SELECTORS = [
  'button',
  'svg',
  'mat-icon',
  '[role="tooltip"]',
  '[aria-hidden="true"]',
  '.katex-html',
];

function codeLanguage(node: Element): string {
  const classes = `${node.getAttribute('class') ?? ''} ${node.parentElement?.getAttribute('class') ?? ''}`;
  const match = classes.match(/(?:language|lang)-([\w+#.-]+)/);
  return match?.[1] ?? '';
}

/** Escolhe uma cerca de crases maior que qualquer sequência de crases do código. */
function fenceFor(code: string): string {
  const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), (m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

export function createConverter(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    hr: '---',
  });
  td.use(gfm);

  td.remove(['script', 'style', 'noscript']);

  td.addRule('ui', {
    filter: (node) => UI_SELECTORS.some((sel) => node.matches(sel)),
    replacement: () => '',
  });

  // KaTeX: usa a anotação TeX original.
  td.addRule('katex', {
    filter: (node) => node.classList.contains('katex') || node.classList.contains('katex-display'),
    replacement: (_content, node) => {
      const el = node as Element;
      const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
      if (!tex) return '';
      const display = el.classList.contains('katex-display') || el.closest('.katex-display') !== null;
      return display ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
    },
  });

  // Blocos de código: mantém a linguagem e ignora botões de copiar.
  td.addRule('fencedCode', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_content, node) => {
      const pre = node as Element;
      const codeEl = pre.querySelector('code') ?? pre;
      const code = (codeEl.textContent ?? '').replace(/\n$/, '');
      const lang = codeLanguage(codeEl) || codeLanguage(pre);
      const fence = fenceFor(code);
      return `\n\n${fence}${lang}\n${code}\n${fence}\n\n`;
    },
  });

  return td;
}

let shared: TurndownService | undefined;

/** Converte HTML de uma resposta em Markdown. */
export function htmlToMarkdown(html: string): string {
  shared ??= createConverter();
  return shared
    .turndown(html)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

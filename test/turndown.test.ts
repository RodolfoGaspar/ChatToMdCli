import { describe, expect, it } from 'vitest';
import { htmlToMarkdown } from '../src/markdown/turndown.js';

describe('htmlToMarkdown', () => {
  it('mantém a linguagem do bloco de código e remove o botão Copiar', () => {
    const html =
      '<div><button>Copiar</button><pre><code class="language-python">print("oi")\n</code></pre></div>';
    expect(htmlToMarkdown(html)).toBe('```python\nprint("oi")\n```');
  });

  it('usa cerca maior quando o código tem crases', () => {
    const html = '<pre><code>a ``` b</code></pre>';
    expect(htmlToMarkdown(html)).toBe('````\na ``` b\n````');
  });

  it('converte tabelas (GFM)', () => {
    const html =
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('| A | B |');
    expect(md).toContain('| 1 | 2 |');
  });

  it('remove ícones e tooltips', () => {
    const html = '<p>Texto<svg><path d="M0"/></svg><span role="tooltip">dica</span></p>';
    expect(htmlToMarkdown(html)).toBe('Texto');
  });

  it('converte KaTeX inline e em bloco', () => {
    const inline =
      '<p>Seja <span class="katex"><span class="katex-mathml"><math><semantics><mi>x</mi>' +
      '<annotation encoding="application/x-tex">x^2</annotation></semantics></math></span>' +
      '<span class="katex-html" aria-hidden="true">x2</span></span> par.</p>';
    expect(htmlToMarkdown(inline)).toBe('Seja $x^2$ par.');

    const block =
      '<span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics>' +
      '<annotation encoding="application/x-tex">\\int_0^1 f</annotation></semantics></math></span></span></span>';
    expect(htmlToMarkdown(block)).toBe('$$\n\\int_0^1 f\n$$');
  });

  it('converte listas e ênfase', () => {
    expect(htmlToMarkdown('<ul><li><strong>um</strong></li><li><em>dois</em></li></ul>')).toBe(
      '-   **um**\n-   *dois*',
    );
  });
});

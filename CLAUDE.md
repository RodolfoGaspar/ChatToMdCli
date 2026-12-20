# ChatToMdCli

CLI `chat2md` em TypeScript (Node 22) que exporta conversas do próprio usuário para Markdown.

## Regras

- Repositório público. Nunca versionar perfil do navegador, cookies, arquivo de estado, caminho do vault, config pessoal ou conversas reais.
- Testes e fixtures usam apenas dados fictícios.
- Acesso às plataformas com baixo volume: uma aba, uma conversa por vez, pausas entre requisições, sem paralelismo.
- Código adaptado de terceiros mantém o aviso de licença em `THIRD_PARTY_NOTICES.md`.
- Rodar `npm test` e `npm run typecheck` antes de cada commit.

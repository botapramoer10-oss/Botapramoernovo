# Equipe Bota pra Moer – site com servidor na Cloudflare

Sem Supabase. Tudo roda na Cloudflare:
- **Contas (e-mail e senha), perfis, listas e posts** → banco de dados **D1** (a senha é guardada só como "hash", nunca em texto).
- **Músicas e capas enviadas** → armazenamento **KV** (até 24 MB por arquivo).
- **Servidor** → `worker.js` (rotas em `/api/...`).

## Como publicar
1. Suba estes arquivos no GitHub: `index.html`, `sw.js`, `manifest.webmanifest`, `worker.js`, `wrangler.jsonc`, `.assetsignore`, `_headers` e os ícones.
2. Em `wrangler.jsonc`, a linha `name` precisa ser igual ao nome do projeto na Cloudflare.
3. Na Cloudflare, o deploy cria sozinho o banco (D1) e o armazenamento (KV).
4. Conta do administrador: em **Workers & Pages → seu projeto → Settings → Variables and Secrets**, crie dois **Secrets**:
   - `ADMIN_EMAIL` = e-mail do administrador
   - `ADMIN_PASSWORD` = senha do administrador
   Depois do próximo deploy, a conta `equipebotapramoer` é criada sozinha com acesso de administrador.

Os arquivos `config.js` e a pasta `supabase/` não são mais usados e podem ser apagados do repositório.

## Menu da música, compartilhar e podcast
- O botão ⋮ de cada música abre: compartilhar, playlist, ocultar, fila, artista, rádio, créditos e código QR.
- Links compartilhados: `seusite/?m=...` (música) e `seusite/?ep=...` (episódio).
- Capítulos de podcast: no player, toque em "Capítulos". Só quem enviou o episódio (ou o administrador) edita.

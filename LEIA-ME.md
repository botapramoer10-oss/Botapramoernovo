# Equipe Bota pra Moer – site com login de verdade

O login agora usa o **Supabase** (grátis): as contas, as senhas (guardadas com segurança pelo próprio Supabase), o perfil, a foto, as playlists e o modo escuro ficam no servidor e acompanham a pessoa em qualquer aparelho. O site fica hospedado no **GitHub Pages** (grátis).

## 1. Criar o projeto no Supabase
1. Entre em https://supabase.com e crie uma conta grátis.
2. **New project**: dê um nome, crie uma senha do banco (guarde) e escolha a região **South America (São Paulo)**.

## 2. Preparar o banco
1. No projeto, abra **SQL Editor > New query**.
2. Cole todo o conteúdo do arquivo `supabase/setup.sql` e clique em **Run**.

3. Ainda no **SQL Editor**, abra outra **New query**, cole o conteúdo de `supabase/02-compartilhado.sql` e clique em **Run**. Esse arquivo cria as tabelas e o armazenamento que fazem músicas, arquivos, feed, comentários, podcasts e o ranking aparecerem para todo mundo.

## 3. Ligar o site ao Supabase
1. Abra **Project Settings > API**.
2. Copie a **Project URL** e a chave **anon public**.
3. Abra o arquivo `config.js` e troque os dois textos "COLE_AQUI..." por esses valores.
   (A chave anon pode ficar pública. Quem protege os dados são as regras criadas no passo 2.)

## 4. Colocar no GitHub (grátis)
1. Crie uma conta em https://github.com e clique em **New repository**. Nome sugerido: `bota-pra-moer`. Deixe **Public**.
2. Clique em **uploading an existing file** e envie **todos** os arquivos desta pasta (inclusive `.nojekyll`, `sw.js`, `manifest.webmanifest`, os ícones e a pasta `supabase`). Clique em **Commit changes**.
3. Vá em **Settings > Pages**. Em **Branch**, escolha `main` e a pasta `/ (root)`, e salve.
4. Em 1 a 2 minutos o site abre em `https://SEU-USUARIO.github.io/bota-pra-moer/`.

## 5. Avisar o Supabase qual é o endereço do site
Em **Authentication > URL Configuration**:
- **Site URL**: o endereço do seu site no GitHub Pages.
- **Redirect URLs**: adicione o mesmo endereço.

Sem isso, os links de confirmar e-mail e de recuperar senha não voltam para o site.

## 6. Escolher como confirmar o e-mail
Em **Authentication > Providers > Email** há a opção **Confirm email**:
- **Ligada**: a pessoa cria a conta e precisa clicar no link que chega no e-mail antes de entrar. É o mais seguro.
- **Desligada**: entra na hora, sem confirmar. Mais simples para testar.

O envio de e-mails do Supabase grátis tem limite de poucos por hora. Para muito movimento, configure um SMTP próprio em **Authentication > SMTP Settings**.

## 7. Conta de administrador
1. No site, crie uma conta com o usuário `admin` (faça isso logo, antes de divulgar o site).
2. No **SQL Editor**, rode:
   `update public.profiles set is_admin = true where username = 'admin';`
3. Entre com essa conta: o painel do administrador só abre para quem tem essa marca.

## 8. Instalar como aplicativo
No celular, abra o site, vá na página "Baixe grátis o app" e toque em **Obter versão mais recente** (Android/Chrome). No iPhone: Safari > Compartilhar > **Adicionar à Tela de Início**.

## Entrar com o Google (opcional)
Ative em **Authentication > Providers > Google** (precisa criar credenciais no Google Cloud) e depois mude `GOOGLE_LOGIN` para `true` em `config.js`.

## O que fica no servidor (igual para todo mundo)
- **Conta e perfil:** usuário, senha, e-mail, nome, foto, modo escuro, tamanho do texto, playlists, retrospectiva e reações do feed acompanham a pessoa em qualquer aparelho.
- **Músicas e episódios enviados:** o cadastro (título, artista, capa) vai para o banco e o arquivo de áudio/vídeo vai para o Storage do Supabase. Quem entra no site vê e ouve.
- **Podcasts criados, feed, comentários e respostas:** aparecem para todos. Quando chega novidade, o site mostra o aviso "Tem novidades no site. Toque para atualizar".
- **Ajustes do administrador:** destaques, itens excluídos e áudios anexados aos itens do catálogo valem para todo mundo.
- **Ranking (Tops):** a contagem de plays soma todos os usuários logados.

## Regras de quem pode o quê
- Qualquer pessoa vê e ouve tudo, sem precisar de conta.
- Quem tem conta envia músicas e episódios, publica no feed e comenta.
- Cada um só edita ou apaga o que é seu. O administrador apaga e edita qualquer coisa.
- Só o administrador muda destaques e itens escondidos.

## Limites do plano grátis
- Arquivo de áudio ou vídeo: **até 50 MB**. Para arquivos maiores, use o campo de link (link direto do arquivo ou vídeo do YouTube).
- O Supabase grátis guarda **1 GB** de arquivos no total.
- Na primeira vez que alguém toca uma música enviada por arquivo, ela baixa inteira e fica guardada no aparelho. Depois toca na hora.
- Nome e foto de quem publica ficam públicos (o e-mail nunca aparece).

## Se você já tinha músicas e arquivos no navegador
Entre com a conta **admin** (ou com o mesmo usuário que enviou) **no mesmo navegador onde estão as músicas**. Na primeira entrada o site envia tudo para o servidor automaticamente e avisa quando terminar. Faça isso uma vez, antes de outras pessoas usarem.

## Observação
Projetos grátis do Supabase são pausados depois de uns 7 dias sem nenhum acesso. É só abrir o painel e clicar em **Restore** para reativar.

# Estoque do Restaurante

Controle de estoque para restaurante. Substitui a lista de mercado no papel: a equipe mantém
as quantidades em dia pelo celular e o dono abre a aba **Avisos** para ver o que precisa comprar.

## O que faz

- **Senha única do restaurante** para entrar (a mesma para toda a equipe).
- **Estoque:** lista de produtos com botões **−** e **+**. Tocar no número abre a contagem exata;
  tocar no nome permite editar nome, unidade e mínimo, ou remover o produto.
- **Avisos:** produtos que chegaram no mínimo ou acabaram, com uma sugestão de quanto comprar.
  No mercado, o botão **Comprei** soma a quantidade comprada direto no estoque.
- **Adicionar:** nome, unidade (un, dz, kg, g, L, ml, pct, cx, lata, fardo), quantidade atual e mínimo.
- Todos veem o mesmo estoque. A lista se atualiza sozinha a cada 30 segundos e quando o app volta para a tela.

## Como funciona por dentro

- Roda na **Cloudflare**: um Worker (`src/index.js`) atende a API em `/api/*` e entrega a página (`public/index.html`).
- Os dados ficam no **Cloudflare D1** (banco SQLite). A tabela está em `migrations/0001_produtos.sql`.
- O **+/−** envia "soma 1"/"tira 1" e o banco faz a conta, então duas pessoas mexendo ao mesmo tempo
  não apagam a alteração uma da outra.
- A sessão dura 30 dias, num cookie assinado (`HttpOnly`, `Secure`).

## Rodar no computador

```bash
npm install
cp .dev.vars.example .dev.vars   # senha local: 1234
npm run dev                      # abre em http://localhost:8787
```

Testes (sobem o sistema com um banco temporário e testam a API):

```bash
npm test
```

## Publicar na Cloudflare

Pelo painel (Workers & Pages → conectar o repositório do GitHub):

- **Branch:** o branch que tem este código.
- **Deploy command:** `npx wrangler deploy` (já é o padrão).
- O banco D1 é criado sozinho na primeira publicação, e a tabela é criada pelo próprio sistema.
- Depois da primeira publicação, em **Settings → Variables and Secrets**, adicione um **Secret**
  chamado `APP_PASSWORD` com a senha do restaurante. Sem ele, o sistema avisa que falta a senha.

Trocar a senha: mude o `APP_PASSWORD`. Quem estava logado precisa entrar de novo.

## Pasta `prototipo/`

Primeira versão, só para ver como ficaria a tela. Os dados ficam apenas no navegador. Não é usada pelo sistema.

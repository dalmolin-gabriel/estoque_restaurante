# Controle de Estoque

Controle de estoque para restaurantes, lanchonetes e qualquer negócio que precisa saber o que comprar.
Substitui a lista de mercado no papel: a equipe mantém as quantidades em dia pelo celular e o dono
abre a aba **Avisos** para ver o que precisa comprar.

## O que faz

- **Contas com e-mail e senha.** Cada estabelecimento cria a sua e tem o próprio estoque; uma conta
  nunca vê o estoque de outra. A equipe entra com o mesmo e-mail e senha.
- **Trocar senha** dentro do sistema (desconecta os outros aparelhos).
- **Estoque:** lista de produtos com botões **−** e **+**. Tocar no número abre a contagem exata;
  tocar no nome permite editar nome, unidade e mínimo, ou remover o produto.
- **Avisos:** produtos que chegaram no mínimo ou acabaram, com **quanto comprar**
  (definido pelo responsável no cadastro ou tocando na quantidade; se ninguém definiu, vai sem número).
  No mercado, o botão **Comprei** soma a quantidade comprada direto no estoque.
  O botão **Mandar lista no WhatsApp** abre a tela "Conferir lista" para ajustar quanto comprar de cada
  produto; ao confirmar, abre o WhatsApp com a lista pronta (e guarda as quantidades para a próxima vez).
- **Instala como app** no celular (ícone na tela inicial, abre em tela cheia). No Android aparece o botão
  "Instalar app"; no iPhone, Safari → Compartilhar → "Adicionar à Tela de Início".
- **Adicionar:** nome, unidade (un, dz, kg, g, L, ml, pct, cx, lata, fardo), quantidade atual e mínimo.
- Todos veem o mesmo estoque. A lista se atualiza sozinha a cada 30 segundos e quando o app volta para a tela.

## Como funciona por dentro

- Roda na **Cloudflare**: um Worker (`src/index.js`) atende a API em `/api/*` e entrega a página (`public/index.html`).
- Os dados ficam no **Cloudflare D1** (banco SQLite). As tabelas (`contas`, `sessoes`, `itens`) são
  criadas pelo próprio sistema; o mesmo esquema está em `migrations/0001_produtos.sql`.
- Senhas guardadas só como hash (PBKDF2). A sessão é um código aleatório num cookie `HttpOnly`;
  no banco fica só o hash dele. Sair apaga a sessão.
- O **+/−** envia "soma 1"/"tira 1" e o banco faz a conta, então duas pessoas mexendo ao mesmo tempo
  não apagam a alteração uma da outra.
- A sessão dura 30 dias.

## Rodar no computador

```bash
npm install
npm run dev      # abre em http://localhost:8787 — crie uma conta para testar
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
- Não precisa configurar senha nem variável: cada estabelecimento cria a conta na tela inicial.

## Ainda não tem

- **Esqueci a senha:** precisa de um serviço de envio de e-mail.
- **Login separado para cada funcionário.**

## Pasta `prototipo/`

Primeira versão, só para ver como ficaria a tela. Os dados ficam apenas no navegador. Não é usada pelo sistema.

## Autores

- **Gabriel Dalmolin** ([@dalmolin-gabriel](https://github.com/dalmolin-gabriel)): ideia, requisitos e publicação na Cloudflare.
- Desenvolvido com o [Claude Code](https://claude.com/claude-code).

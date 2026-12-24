# Controle de Estoque

Controle de estoque para restaurantes, lanchonetes e qualquer negócio que precisa saber o que comprar.
Substitui a lista de mercado no papel: a equipe mantém as quantidades em dia pelo celular e o dono
abre a aba **Avisos** para ver o que precisa comprar.

## O que faz

- **Contas com e-mail e senha.** Cada estabelecimento cria a sua e tem o próprio estoque; uma conta
  nunca vê o estoque de outra. A equipe entra com o mesmo e-mail e senha.
- **Trocar senha** dentro do sistema (desconecta os outros aparelhos).
- **Estoque:** só para ver. A quantidade **não muda à mão**: só por **Vender**, **Comprar** ou **Registrar perda**,
  e tudo fica registrado. Tocar no nome permite editar nome, unidade, mínimo, preço e código, ou remover o produto.
- **Registrar perda** (botão no Estoque): o que saiu sem ser vendido. Bipa o produto, a quantidade e o motivo
  (**Venceu, Quebrou, Sumiu, Consumo**). Sai do estoque, aparece na aba Vendas no dia e pode ser cancelada.
- **Avisos:** produtos que chegaram no mínimo ou acabaram, com **quanto comprar**
  (definido pelo responsável no cadastro ou tocando na quantidade; se ninguém definiu, vai sem número).
  No mercado, o botão **Comprei** abre o **Comprar** com o produto na lista, para registrar a compra.
  O botão **Mandar lista no WhatsApp** abre a tela "Conferir lista" para ajustar quanto comprar de cada
  produto; ao confirmar, abre o WhatsApp com a lista pronta (e guarda as quantidades para a próxima vez).
- **Instala como app** no celular (ícone na tela inicial, abre em tela cheia). No Android aparece o botão
  "Instalar app"; no iPhone, Safari → Compartilhar → "Adicionar à Tela de Início".
- **Produto novo** (dentro da aba Comprar): nome, código de barras (bipa a embalagem ou lê pela câmera),
  quanto comprou, unidade (un, dz, kg, g, L, ml, pct, cx, lata, fardo), preço de venda e mínimo.
  O que foi comprado já entra no estoque como uma compra registrada.
- **Vender:** bipa os produtos com o leitor de código de barras (ou busca pelo nome), ajusta a quantidade,
  escolhe **Dinheiro, Pix, Débito ou Crédito** e finaliza. O estoque baixa na hora. Venda maior que o
  estoque é bloqueada, com opção de **corrigir o estoque** ou **vender só o que tem**. O sistema só anota
  a forma de pagamento: não cobra, não liga na maquininha e não emite nota fiscal.
- **Comprar:** aba ao lado de Vender, para o que o próprio estabelecimento comprou. Bipa o que chegou e o
  estoque sobe. Cada compra fica registrada em "Últimas compras".
- **Vendas:** total do dia e quanto entrou em cada forma de pagamento, lista das vendas e dias anteriores.
- **Cancelar** venda ou compra errada: o estoque é desfeito e o registro fica marcado como cancelado.
- **Leitor de código de barras:** qualquer leitor USB ou Bluetooth que funcione como teclado. A câmera do
  celular funciona no Chrome do Android; no iPhone, use um leitor Bluetooth.
- Todos veem o mesmo estoque. A lista se atualiza sozinha a cada 30 segundos e quando o app volta para a tela.

## Como funciona por dentro

- Roda na **Cloudflare**: um Worker (`src/index.js`) atende a API em `/api/*` e entrega a página (`public/index.html`).
- Os dados ficam no **Cloudflare D1** (banco SQLite). As tabelas (`contas`, `sessoes`, `itens`, `vendas`, `venda_itens`, `entradas`, `entrada_itens`) são
  criadas pelo próprio sistema; o mesmo esquema está em `migrations/0001_produtos.sql`.
- Senhas guardadas só como hash (PBKDF2). A sessão é um código aleatório num cookie `HttpOnly`;
  no banco fica só o hash dele. Sair apaga a sessão.
- A API recusa mudar a quantidade direto: o estoque só muda por venda, compra ou perda, cada uma registrada.
- A sessão dura 30 dias.
- Venda e entrada são gravadas num lote só do banco (tudo ou nada). O estoque não aceita valor negativo,
  então duas vendas ao mesmo tempo nunca passam do que tem.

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
- **Nota fiscal, maquininha e Pix com QR code.**

## Pasta `prototipo/`

Primeira versão, só para ver como ficaria a tela. Os dados ficam apenas no navegador. Não é usada pelo sistema.

## Autores

- **Gabriel Dalmolin** ([@dalmolin-gabriel](https://github.com/dalmolin-gabriel)): ideia, requisitos e publicação na Cloudflare.
- Desenvolvido com o [Claude Code](https://claude.com/claude-code).

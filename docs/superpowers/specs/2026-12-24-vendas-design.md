# Vendas com código de barras — design

## Por que

Lojas pequenas (loja de doce, mercadinho) sem sistema de caixa querem que a venda
baixe o estoque sozinha e querem saber quanto venderam no dia, por forma de pagamento.
Exemplo do Gabriel: bipa o saco de arroz, o sistema sabe que é arroz porque o código
foi cadastrado, e desconta do estoque. No fim do dia: "R$ 100 no dinheiro, 15 no Pix,
30 no débito, 500 no crédito".

## Objetivos

- Produto ganha **preço de venda** e **código de barras** (ambos opcionais).
- Aba **Vender**: bipar (ou buscar/tocar) produtos, ajustar quantidade, ver o total,
  escolher a forma de pagamento (Dinheiro, Pix, Débito, Crédito) e finalizar.
  Finalizar baixa o estoque na hora; Avisos e lista do WhatsApp continuam iguais.
- Aba **Vendas**: total do dia, total por forma de pagamento, lista das vendas
  (horário, itens, total). Navegar para dias anteriores.
- **Comprar (entrada bipada)**: aba própria ao lado de Vender (pedido do Gabriel, 24/12: "mais didático"); o cadastro de produto virou o botão "Novo produto" no Estoque para a barra continuar com 5 abas.
  Bipa (ou busca) cada produto que chegou, ajusta a quantidade ("50 paçocas") e confirma;
  o estoque sobe na hora. Cada entrada fica registrada (data, hora, itens, quantidades) e
  aparece em "Últimas entradas". Pedido do Gabriel: tudo que entra e tudo que sai é bipado,
  para o estoque fechar sozinho (entrou 50, vendeu 10, ficou 40).
  Cancelar uma entrada tira do estoque de novo, e é recusado se o estoque ficaria negativo.
  O +/−, a contagem exata e o "Comprei" dos Avisos continuam existindo.
- **Cancelar venda**: devolve o estoque; a venda fica marcada "cancelada", nunca apagada,
  e não entra nos totais.

## Fora do escopo (anti-objetivos)

- Cobrar de verdade: nada de maquininha, Pix com QR code ou dados de cartão.
  O sistema só **anota** como foi pago.
- Nota fiscal, troco, fechamento de caixa, desconto, logins por funcionário.

## Decisões

- **Leitor de código de barras**: o leitor USB/Bluetooth funciona como um teclado
  (digita o código e aperta Enter). A aba Vender tem um campo sempre focado
  "Bipe ou busque"; Enter com código cadastrado adiciona 1 un do produto à venda (ou à entrada, na tela
  Receber mercadoria, que usa o mesmo campo).
  Funciona no computador, Android e iPhone.
- **Câmera**: botão de câmera onde o navegador tem leitor de código embutido
  (Chrome no Android, Chrome no computador). No iPhone o botão não aparece
  nesta versão (precisaria de biblioteca extra); lá vale o leitor Bluetooth ou digitar.
- **Cada bipe = 1 unidade do produto.** O saco de arroz de 5 kg é cadastrado como
  "Arroz 5 kg" contado em "un". Produto vendido a granel (kg) entra pela busca e a
  quantidade é digitada (aceita "0,350").
- **Código não cadastrado**: mostra "Código não cadastrado" e oferece ligar o código
  a um produto existente ou criar um produto novo com ele.
- **Produto sem preço** não pode ser vendido; aparece com "Definir preço".
- **Venda maior que o estoque é bloqueada** (decisão do Gabriel: "como vou vender 10 balas se só tenho 8?").
  O servidor recusa a venda inteira se algum item passar do estoque, conferindo dentro da
  mesma transação (duas vendas ao mesmo tempo não podem passar juntas). A tela mostra
  "Bala: só tem 8 no estoque" com **Corrigir estoque** (abre a contagem exata) e
  **Vender só 8** (reduz a quantidade na venda).
- **Dinheiro em centavos inteiros** no banco (evita erro de arredondamento).
- **Histórico estável**: cada item da venda guarda nome, unidade e preço do momento;
  editar ou remover o produto depois não muda vendas antigas.
- **Atomicidade**: registrar a venda, os itens e a baixa de estoque num único
  `batch` do D1 (transação). Cancelar devolve o estoque no mesmo esquema e só uma vez.
- **"Hoje"** é o dia no fuso do aparelho: o navegador manda início e fim do dia.
- Código de barras é único por conta (duas contas podem ter o mesmo código).

## Abordagens consideradas

1. **Só baixa de estoque, sem preço** — simples, mas não dá o total do dia, que foi pedido.
2. **Venda com preço e forma de pagamento anotada (escolhida)** — dá o relatório pedido
   sem os riscos de mexer com dinheiro de verdade.
3. **Caixa completo com maquininha/nota fiscal** — muito maior, depende de terceiros,
   contador e Fazenda; fica para quando um cliente pedir.

## Tabelas novas

- `itens`: colunas novas `preco_centavos INTEGER NULL CHECK(>=0)`, `codigo TEXT NULL`,
  índice único `(conta_id, codigo)`.
- `vendas(id, conta_id, criada_em, pagamento, total_centavos, cancelada_em NULL)`
- `venda_itens(id, venda_id, item_id NULL, nome, unidade, quantidade, preco_centavos)`
- `entradas(id, conta_id, criada_em, cancelada_em NULL)`
- `entrada_itens(id, entrada_id, item_id NULL, nome, unidade, quantidade)`

## Para quem construir decidir

Layout exato das abas no celular, textos de ajuda, formato da lista de vendas.

## Adendo (24/12): estoque só muda por venda, compra ou perda

Pedido do Gabriel: "como é que eu vou tirar do estoque um negócio que eu não vendi? Não quero que dê
para fazer manual." Decisões:

- Estoque vira só leitura: saem o −/+, a contagem exata e o "Comprei" direto. A API recusa
  `PATCH quantidade` (400) e o `/ajuste` deixa de existir. Produto criado com quantidade > 0 sempre
  registra a compra junto.
- **Perda** (aprovada pelo Gabriel): bipa o produto, quantidade e motivo (`venceu`, `quebrou`, `sumiu`,
  `consumo`). Tira do estoque, não deixa tirar mais do que tem, fica registrada com hora e motivo,
  aparece no relatório do dia e pode ser cancelada (o estoque volta). Botão "Registrar perda" no Estoque.
- "Comprei" nos Avisos abre o Comprar com o produto na lista. Na venda maior que o estoque,
  "Corrigir estoque" vira "Registrar compra".

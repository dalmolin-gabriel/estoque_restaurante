// Vendas, entradas, preço e código de barras. Sobe o sistema numa porta própria
// (roda junto com api.test.mjs). Rodar: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORTA = 8798;
const BASE = `http://127.0.0.1:${PORTA}`;
const pasta = mkdtempSync(join(tmpdir(), "estoque-vendas-"));
let servidor;

function aparelho() {
  let cookie = "";
  return async function req(caminho, { method = "GET", body } = {}) {
    const r = await fetch(BASE + caminho, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    return { status: r.status, dados: await r.json().catch(() => null) };
  };
}

const loja = aparelho();   // loja de doce
const caixa2 = aparelho(); // outro celular da mesma loja
const outra = aparelho();  // outro estabelecimento

before(async () => {
  servidor = spawn("npx", ["wrangler", "dev", "--port", String(PORTA), "--inspector-port", "9230", "--ip", "127.0.0.1", "--persist-to", pasta],
    { stdio: "ignore", detached: true, env: { ...process.env, NO_PROXY: "*", CI: "1" } });
  for (let i = 0; i < 120; i++) {
    try { await fetch(BASE + "/api/sessao"); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  assert.equal((await loja("/api/cadastro", { method: "POST", body: { email: "doce@loja.com", senha: "senha-da-loja" } })).status, 201);
  assert.equal((await caixa2("/api/login", { method: "POST", body: { email: "doce@loja.com", senha: "senha-da-loja" } })).status, 200);
  assert.equal((await outra("/api/cadastro", { method: "POST", body: { email: "mercado@x.com", senha: "senha-do-mercado" } })).status, 201);
});

after(() => {
  try { process.kill(-servidor.pid); } catch {}
  rmSync(pasta, { recursive: true, force: true });
});

const novo = async (quem, body) => {
  const r = await quem("/api/produtos", { method: "POST", body: { unidade: "un", quantidade: 0, minimo: 0, ...body } });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  return r.dados.produto;
};
const estoque = async (id) => (await loja("/api/produtos")).dados.produtos.find((p) => p.id === id)?.quantidade;

/* ---------- Task 1: preço e código ---------- */

test("preço e código: opcionais, editáveis e únicos por conta", async () => {
  const semNada = await novo(loja, { nome: "Pirulito" });
  assert.equal(semNada.preco_centavos, null);
  assert.equal(semNada.codigo, null);

  const p = await novo(loja, { nome: "Paçoca", preco_centavos: 350, codigo: "7891000100103" });
  assert.equal(p.preco_centavos, 350);
  assert.equal(p.codigo, "7891000100103");

  let r = await loja(`/api/produtos/${p.id}`, { method: "PATCH", body: { preco_centavos: 400, codigo: " 7891000100110 " } });
  assert.equal(r.status, 200);
  assert.equal(r.dados.produto.preco_centavos, 400);
  assert.equal(r.dados.produto.codigo, "7891000100110");

  // Mesmo código em outro produto da mesma conta: recusado
  r = await loja(`/api/produtos/${semNada.id}`, { method: "PATCH", body: { codigo: "7891000100110" } });
  assert.equal(r.status, 409);
  assert.match(r.dados.erro, /Paçoca/);
  // Outra conta pode usar o mesmo código
  await novo(outra, { nome: "Paçoca", codigo: "7891000100110" });

  for (const body of [{ preco_centavos: -1 }, { preco_centavos: 1.5 }, { preco_centavos: "3,50" }, { codigo: "a b" }, { codigo: "x".repeat(65) }]) {
    assert.equal((await loja(`/api/produtos/${semNada.id}`, { method: "PATCH", body })).status, 400, JSON.stringify(body));
  }
  r = await loja(`/api/produtos/${p.id}`, { method: "PATCH", body: { codigo: "", preco_centavos: null } });
  assert.equal(r.dados.produto.codigo, null);
  assert.equal(r.dados.produto.preco_centavos, null);
});

/* ---------- Task 2: registrar venda ---------- */

const vender = (quem, itens, pagamento = "dinheiro") => quem("/api/vendas", { method: "POST", body: { pagamento, itens } });

test("venda baixa o estoque e guarda o total", async () => {
  const bala = await novo(loja, { nome: "Bala", quantidade: 20, minimo: 5, preco_centavos: 350 });
  const choc = await novo(loja, { nome: "Chocolate", quantidade: 3, preco_centavos: 1250 });
  const r = await vender(loja, [{ id: bala.id, quantidade: 2 }, { id: choc.id, quantidade: 1 }], "pix");
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.equal(r.dados.venda.total_centavos, 2 * 350 + 1250);
  assert.equal(r.dados.venda.pagamento, "pix");
  assert.equal(r.dados.venda.itens.length, 2);
  assert.equal(await estoque(bala.id), 18);
  assert.equal(await estoque(choc.id), 2);
  assert.equal(r.dados.produtos.find((p) => p.id === bala.id).quantidade, 18);
});

test("mesmo produto duas vezes no pedido é somado", async () => {
  const p = await novo(loja, { nome: "Chiclete", quantidade: 5, preco_centavos: 50 });
  let r = await vender(loja, [{ id: p.id, quantidade: 3 }, { id: p.id, quantidade: 3 }]);
  assert.equal(r.status, 409); // 6 > 5
  assert.equal(await estoque(p.id), 5);
  r = await vender(loja, [{ id: p.id, quantidade: 2 }, { id: p.id, quantidade: 3 }]);
  assert.equal(r.status, 201);
  assert.equal(r.dados.venda.itens.length, 1);
  assert.equal(r.dados.venda.itens[0].quantidade, 5);
  assert.equal(await estoque(p.id), 0);
});

test("venda maior que o estoque é bloqueada e diz o que falta", async () => {
  const p = await novo(loja, { nome: "Bala de goma", quantidade: 8, preco_centavos: 100 });
  const outro = await novo(loja, { nome: "Pé de moleque", quantidade: 10, preco_centavos: 200 });
  const r = await vender(loja, [{ id: outro.id, quantidade: 1 }, { id: p.id, quantidade: 10 }]);
  assert.equal(r.status, 409);
  assert.deepEqual(r.dados.faltando, [{ id: p.id, nome: "Bala de goma", unidade: "un", tem: 8, pede: 10 }]);
  assert.equal(await estoque(p.id), 8);
  assert.equal(await estoque(outro.id), 10); // nada da venda passou
});

test("vendas ao mesmo tempo nunca passam do estoque", async () => {
  const p = await novo(loja, { nome: "Trufa", quantidade: 5, preco_centavos: 500 });
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => vender(i % 2 ? loja : caixa2, [{ id: p.id, quantidade: 1 }])));
  assert.equal(rs.filter((r) => r.status === 201).length, 5);
  assert.ok(rs.every((r) => r.status === 201 || r.status === 409));
  assert.equal(await estoque(p.id), 0);
});

test("venda recusa pedido inválido, produto sem preço e produto de outra conta", async () => {
  const semPreco = await novo(loja, { nome: "Doce sem preço", quantidade: 5 });
  const daOutra = await novo(outra, { nome: "Arroz 5 kg", quantidade: 5, preco_centavos: 3290 });
  const ok = await novo(loja, { nome: "Cocada", quantidade: 5, preco_centavos: 300 });
  let r = await vender(loja, [{ id: semPreco.id, quantidade: 1 }]);
  assert.equal(r.status, 400);
  assert.match(r.dados.erro, /Doce sem preço/);
  assert.equal((await vender(loja, [{ id: daOutra.id, quantidade: 1 }])).status, 404);
  for (const [itens, pag] of [[[], "pix"], [[{ id: ok.id, quantidade: 0 }], "pix"], [[{ id: ok.id, quantidade: -1 }], "pix"],
    [[{ id: ok.id, quantidade: "1" }], "pix"], [[{ id: ok.id, quantidade: 1 }], "cheque"]]) {
    assert.equal((await vender(loja, itens, pag)).status, 400, JSON.stringify([itens, pag]));
  }
  assert.equal(await estoque(ok.id), 5);
});

test("venda a granel aceita quantidade com vírgula", async () => {
  const p = await novo(loja, { nome: "Amendoim", unidade: "kg", quantidade: 2, preco_centavos: 2000 });
  const r = await vender(loja, [{ id: p.id, quantidade: 0.35 }]);
  assert.equal(r.status, 201);
  assert.equal(r.dados.venda.total_centavos, 700);
  assert.equal(await estoque(p.id), 1.65);
});

/* ---------- Task 3: listar e cancelar ---------- */

const dia = () => {
  const de = new Date(Date.now() - 3600e3).toISOString();
  const ate = new Date(Date.now() + 3600e3).toISOString();
  return `de=${encodeURIComponent(de)}&ate=${encodeURIComponent(ate)}`;
};

test("lista as vendas do período com resumo por forma de pagamento", async () => {
  const p = await novo(outra, { nome: "Feijão", quantidade: 100, preco_centavos: 1000 });
  await vender(outra, [{ id: p.id, quantidade: 10 }], "dinheiro");
  await vender(outra, [{ id: p.id, quantidade: 1 }, { id: p.id, quantidade: 0.5 }], "pix");
  await vender(outra, [{ id: p.id, quantidade: 3 }], "debito");
  await vender(outra, [{ id: p.id, quantidade: 50 }], "credito");
  const r = await outra(`/api/vendas?${dia()}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.dados.resumo, { total: 64500, dinheiro: 10000, pix: 1500, debito: 3000, credito: 50000 });
  assert.equal(r.dados.vendas.length, 4);
  assert.equal(r.dados.vendas[0].pagamento, "credito"); // mais nova primeiro
  assert.equal(r.dados.vendas[0].itens[0].nome, "Feijão");
  // Fora do período: nada
  const longe = await outra(`/api/vendas?de=2020-01-01T00:00:00.000Z&ate=2020-01-02T00:00:00.000Z`);
  assert.deepEqual(longe.dados.vendas, []);
  assert.equal(longe.dados.resumo.total, 0);
  // Outra conta não vê
  assert.ok((await loja(`/api/vendas?${dia()}`)).dados.vendas.every((v) => v.itens[0].nome !== "Feijão"));
  assert.equal((await outra("/api/vendas?de=ontem&ate=hoje")).status, 400);
});

test("cancelar venda devolve o estoque uma vez só e sai do resumo", async () => {
  const p = await novo(outra, { nome: "Leite", quantidade: 10, preco_centavos: 600 });
  const v = (await vender(outra, [{ id: p.id, quantidade: 4 }], "pix")).dados.venda;
  const antes = (await outra(`/api/vendas?${dia()}`)).dados.resumo.pix;
  assert.equal((await loja(`/api/vendas/${v.id}/cancelar`, { method: "POST" })).status, 404); // outra conta
  const rs = await Promise.all([1, 2, 3].map(() => outra(`/api/vendas/${v.id}/cancelar`, { method: "POST" })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409]);
  const lista = (await outra("/api/produtos")).dados.produtos;
  assert.equal(lista.find((x) => x.id === p.id).quantidade, 10);
  const depois = await outra(`/api/vendas?${dia()}`);
  assert.equal(depois.dados.resumo.pix, antes - 2400);
  assert.ok(depois.dados.vendas.find((x) => x.id === v.id).cancelada_em);
});

test("venda de produto apagado continua na lista e pode ser cancelada", async () => {
  const p = await novo(outra, { nome: "Pão de mel", quantidade: 3, preco_centavos: 450 });
  const v = (await vender(outra, [{ id: p.id, quantidade: 1 }])).dados.venda;
  await outra(`/api/produtos/${p.id}`, { method: "DELETE" });
  const lista = (await outra(`/api/vendas?${dia()}`)).dados.vendas;
  assert.equal(lista.find((x) => x.id === v.id).itens[0].nome, "Pão de mel");
  assert.equal((await outra(`/api/vendas/${v.id}/cancelar`, { method: "POST" })).status, 200);
});

/* ---------- Task 4: entradas ---------- */

const receber = (quem, itens) => quem("/api/entradas", { method: "POST", body: { itens } });

test("entrou 50, vendeu 10, ficou 40", async () => {
  const p = await novo(loja, { nome: "Paçoca rolha", preco_centavos: 150 });
  const e = await receber(loja, [{ id: p.id, quantidade: 50 }]);
  assert.equal(e.status, 201, JSON.stringify(e.dados));
  assert.equal(e.dados.produtos[0].quantidade, 50);
  assert.equal((await vender(loja, [{ id: p.id, quantidade: 10 }])).status, 201);
  assert.equal(await estoque(p.id), 40);
  const ultimas = (await loja("/api/entradas")).dados.entradas;
  assert.equal(ultimas[0].id, e.dados.entrada.id);
  assert.deepEqual(ultimas[0].itens.map((i) => [i.nome, i.quantidade]), [["Paçoca rolha", 50]]);
});

test("produto sem preço pode entrar; outra conta não", async () => {
  const p = await novo(loja, { nome: "Embalagem" });
  assert.equal((await receber(loja, [{ id: p.id, quantidade: 100 }])).status, 201);
  assert.equal((await receber(outra, [{ id: p.id, quantidade: 1 }])).status, 404);
  assert.equal((await receber(loja, [])).status, 400);
});

test("cancelar entrada tira do estoque, mas não se já foi vendido", async () => {
  const p = await novo(loja, { nome: "Brigadeiro", preco_centavos: 300 });
  const e1 = (await receber(loja, [{ id: p.id, quantidade: 10 }])).dados.entrada;
  assert.equal((await loja(`/api/entradas/${e1.id}/cancelar`, { method: "POST" })).status, 200);
  assert.equal(await estoque(p.id), 0);
  assert.equal((await loja(`/api/entradas/${e1.id}/cancelar`, { method: "POST" })).status, 409);

  const e2 = (await receber(loja, [{ id: p.id, quantidade: 10 }])).dados.entrada;
  await vender(loja, [{ id: p.id, quantidade: 4 }]);
  const r = await loja(`/api/entradas/${e2.id}/cancelar`, { method: "POST" });
  assert.equal(r.status, 409);
  assert.match(r.dados.erro, /Brigadeiro/);
  assert.equal(await estoque(p.id), 6);
  assert.ok(!(await loja("/api/entradas")).dados.entradas.find((x) => x.id === e2.id).cancelada_em);
});

/* ---------- Produto novo pela tela Comprar ---------- */

test("produto novo pela compra: cria e registra a compra junto", async () => {
  const r = await loja("/api/produtos", { method: "POST",
    body: { nome: "Bolacha", unidade: "pct", quantidade: 24, minimo: 6, preco_centavos: 450, codigo: "7896000000017", registrar_compra: true } });
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.equal(r.dados.produto.quantidade, 24);
  const ultima = (await loja("/api/entradas")).dados.entradas[0];
  assert.deepEqual(ultima.itens.map((i) => [i.item_id, i.nome, i.quantidade]), [[r.dados.produto.id, "Bolacha", 24]]);
  // Cancelar essa compra zera o estoque do produto
  assert.equal((await loja(`/api/entradas/${ultima.id}/cancelar`, { method: "POST" })).status, 200);
  assert.equal(await estoque(r.dados.produto.id), 0);
});

test("produto novo pela compra: nome repetido não cria nada", async () => {
  const antes = (await loja("/api/entradas")).dados.entradas.length;
  const r = await loja("/api/produtos", { method: "POST", body: { nome: "bolacha", quantidade: 5, registrar_compra: true } });
  assert.equal(r.status, 409);
  assert.equal((await loja("/api/entradas")).dados.entradas.length, antes);
});

test("produto novo pela compra com quantidade 0: só cria, sem compra", async () => {
  const antes = (await loja("/api/entradas")).dados.entradas.length;
  const r = await loja("/api/produtos", { method: "POST", body: { nome: "Canudo", quantidade: 0, registrar_compra: true } });
  assert.equal(r.status, 201);
  assert.equal((await loja("/api/entradas")).dados.entradas.length, antes);
});

/* ---------- Perdas ---------- */

const perder = (quem, itens, motivo = "venceu") => quem("/api/perdas", { method: "POST", body: { motivo, itens } });

test("perda tira do estoque, fica registrada com o motivo e pode ser cancelada", async () => {
  const p = await novo(loja, { nome: "Iogurte", quantidade: 10, preco_centavos: 400 });
  const r = await perder(loja, [{ id: p.id, quantidade: 2 }], "venceu");
  assert.equal(r.status, 201, JSON.stringify(r.dados));
  assert.equal(r.dados.produtos[0].quantidade, 8);
  const lista = (await loja(`/api/perdas?${dia()}`)).dados.perdas;
  const essa = lista.find((x) => x.id === r.dados.perda.id);
  assert.equal(essa.motivo, "venceu");
  assert.deepEqual(essa.itens.map((i) => [i.nome, i.quantidade]), [["Iogurte", 2]]);
  // Perda não entra no total de vendas
  const vendas = (await loja(`/api/vendas?${dia()}`)).dados;
  assert.ok(vendas.vendas.every((v) => v.itens.every((i) => i.nome !== "Iogurte")));
  // Cancelar devolve, uma vez só
  assert.equal((await outra(`/api/perdas/${essa.id}/cancelar`, { method: "POST" })).status, 404);
  assert.equal((await loja(`/api/perdas/${essa.id}/cancelar`, { method: "POST" })).status, 200);
  assert.equal((await loja(`/api/perdas/${essa.id}/cancelar`, { method: "POST" })).status, 409);
  assert.equal(await estoque(p.id), 10);
});

test("perda não tira mais do que tem e recusa motivo inválido", async () => {
  const p = await novo(loja, { nome: "Ovo", quantidade: 3 });
  const r = await perder(loja, [{ id: p.id, quantidade: 5 }], "quebrou");
  assert.equal(r.status, 409);
  assert.equal(r.dados.faltando[0].tem, 3);
  assert.equal((await perder(loja, [{ id: p.id, quantidade: 1 }], "festa")).status, 400);
  for (const motivo of ["venceu", "quebrou", "sumiu", "consumo"]) {
    assert.equal((await perder(loja, [{ id: p.id, quantidade: 0.5 }], motivo)).status, 201, motivo);
  }
  assert.equal(await estoque(p.id), 1);
});

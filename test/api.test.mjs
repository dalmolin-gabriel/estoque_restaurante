// Sobe o sistema localmente (banco temporário) e testa a API de ponta a ponta.
// Rodar: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORTA = 8799;
const BASE = `http://127.0.0.1:${PORTA}`;
const pasta = mkdtempSync(join(tmpdir(), "estoque-teste-"));
let servidor;

// Cada "aparelho" guarda o próprio cookie.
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
    return { status: r.status, dados: await r.json().catch(() => null), set };
  };
}

const bar = aparelho();      // dono do Bar do Zé
const barFunc = aparelho();  // funcionário do bar, outro celular
const padaria = aparelho();  // outra empresa
const estranho = aparelho(); // ninguém logado

before(async () => {
  // Simula o banco que já está no ar: tabela de itens criada antes da coluna "comprar" existir.
  execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--persist-to", pasta, "--command",
    `CREATE TABLE itens (id INTEGER PRIMARY KEY AUTOINCREMENT, conta_id INTEGER NOT NULL, nome TEXT NOT NULL COLLATE NOCASE,
     unidade TEXT NOT NULL DEFAULT 'un', quantidade REAL NOT NULL DEFAULT 0 CHECK (quantidade >= 0),
     minimo REAL NOT NULL DEFAULT 0 CHECK (minimo >= 0), atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (conta_id, nome))`], { stdio: "ignore", env: { ...process.env, NO_PROXY: "*", CI: "1" } });
  servidor = spawn("npx", ["wrangler", "dev", "--port", String(PORTA), "--ip", "127.0.0.1", "--persist-to", pasta],
    { stdio: "ignore", detached: true, env: { ...process.env, NO_PROXY: "*", CI: "1" } });
  for (let i = 0; i < 120; i++) {
    try { await fetch(BASE + "/api/sessao"); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error("O servidor local não subiu");
});

after(() => {
  try { process.kill(-servidor.pid); } catch {}
  rmSync(pasta, { recursive: true, force: true });
});

test("sem entrar, a API recusa", async () => {
  assert.equal((await estranho("/api/produtos")).status, 401);
  assert.equal((await estranho("/api/produtos", { method: "POST", body: { nome: "X" } })).status, 401);
});

test("cadastro recusa e-mail inválido e senha curta", async () => {
  assert.equal((await estranho("/api/cadastro", { method: "POST", body: { email: "zé", senha: "12345678" } })).status, 400);
  assert.equal((await estranho("/api/cadastro", { method: "POST", body: { email: "ze@bar.com", senha: "1234567" } })).status, 400);
});

test("cria conta e já entra", async () => {
  const r = await bar("/api/cadastro", { method: "POST", body: { email: " Ze@Bar.com ", senha: "senha-do-bar" } });
  assert.equal(r.status, 201);
  assert.equal(r.dados.email, "ze@bar.com");
  assert.match(r.set, /HttpOnly/);
  assert.deepEqual((await bar("/api/sessao")).dados, { email: "ze@bar.com" });
});

test("não deixa criar duas contas com o mesmo e-mail", async () => {
  const r = await estranho("/api/cadastro", { method: "POST", body: { email: "ZE@bar.com", senha: "outra-senha" } });
  assert.equal(r.status, 409);
});

test("login: senha errada ou e-mail que não existe dão a mesma mensagem", async () => {
  const a = await barFunc("/api/login", { method: "POST", body: { email: "ze@bar.com", senha: "errada123" } });
  const b = await barFunc("/api/login", { method: "POST", body: { email: "ninguem@bar.com", senha: "senha-do-bar" } });
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal(a.dados.erro, b.dados.erro);
});

test("login certo entra (e-mail sem diferença de maiúsculas)", async () => {
  const r = await barFunc("/api/login", { method: "POST", body: { email: "ZE@BAR.COM", senha: "senha-do-bar" } });
  assert.equal(r.status, 200);
  assert.equal((await barFunc("/api/sessao")).status, 200);
});

test("cookie inventado é recusado", async () => {
  const r = await fetch(BASE + "/api/produtos", { headers: { Cookie: "sessao=inventado" } });
  assert.equal(r.status, 401);
});

test("cadastra produto e não deixa repetir o nome na mesma conta", async () => {
  const r = await bar("/api/produtos", { method: "POST", body: { nome: "  Ovos ", unidade: "un", quantidade: 30, minimo: 12 } });
  assert.equal(r.status, 201);
  assert.equal(r.dados.produto.nome, "Ovos");
  const dup = await bar("/api/produtos", { method: "POST", body: { nome: "ovos", unidade: "un", quantidade: 1, minimo: 1 } });
  assert.equal(dup.status, 409);
});

test("dois aparelhos da mesma conta veem o mesmo estoque", async () => {
  const nomes = (await barFunc("/api/produtos")).dados.produtos.map((p) => p.nome);
  assert.deepEqual(nomes, ["Ovos"]);
});

test("uma conta não vê nem mexe no estoque da outra", async () => {
  await padaria("/api/cadastro", { method: "POST", body: { email: "pao@padaria.com", senha: "senha-da-padaria" } });
  // A padaria pode ter um produto com o mesmo nome
  assert.equal((await padaria("/api/produtos", { method: "POST", body: { nome: "Ovos", unidade: "dz", quantidade: 2, minimo: 1 } })).status, 201);
  assert.deepEqual((await padaria("/api/produtos")).dados.produtos.map((p) => p.unidade), ["dz"]);

  const ovosDoBar = (await bar("/api/produtos")).dados.produtos[0];
  assert.equal((await padaria(`/api/produtos/${ovosDoBar.id}/ajuste`, { method: "POST", body: { delta: -5 } })).status, 404);
  assert.equal((await padaria(`/api/produtos/${ovosDoBar.id}`, { method: "PATCH", body: { quantidade: 0 } })).status, 404);
  assert.equal((await padaria(`/api/produtos/${ovosDoBar.id}`, { method: "DELETE" })).status, 404);
  assert.equal((await bar("/api/produtos")).dados.produtos[0].quantidade, 30);
});

test("recusa dados inválidos de produto", async () => {
  for (const body of [
    { nome: "", quantidade: 1, minimo: 1 },
    { nome: "Sal", quantidade: -1, minimo: 1 },
    { nome: "Sal", quantidade: "dez", minimo: 1 },
    { nome: "Sal", unidade: "tonelada", quantidade: 1, minimo: 1 },
  ]) {
    assert.equal((await bar("/api/produtos", { method: "POST", body })).status, 400, JSON.stringify(body));
  }
});

test("+/− mexe na quantidade e nunca fica negativa", async () => {
  const { dados } = await bar("/api/produtos", { method: "POST", body: { nome: "Tomate", unidade: "kg", quantidade: 1, minimo: 3 } });
  const id = dados.produto.id;
  let r = await bar(`/api/produtos/${id}/ajuste`, { method: "POST", body: { delta: 2.5 } });
  assert.equal(r.dados.produto.quantidade, 3.5);
  r = await bar(`/api/produtos/${id}/ajuste`, { method: "POST", body: { delta: -10 } });
  assert.equal(r.dados.produto.quantidade, 0);
});

test("duas pessoas apertando + ao mesmo tempo: nenhuma alteração se perde", async () => {
  const { dados } = await bar("/api/produtos", { method: "POST", body: { nome: "Arroz", unidade: "kg", quantidade: 0, minimo: 5 } });
  const id = dados.produto.id;
  await Promise.all(Array.from({ length: 10 }, (_, i) =>
    (i % 2 ? bar : barFunc)(`/api/produtos/${id}/ajuste`, { method: "POST", body: { delta: 1 } })));
  assert.equal((await bar("/api/produtos")).dados.produtos.find((p) => p.id === id).quantidade, 10);
});

test("edita contagem, mínimo e nome", async () => {
  const ovos = (await bar("/api/produtos")).dados.produtos.find((p) => p.nome === "Ovos");
  const r = await bar(`/api/produtos/${ovos.id}`, { method: "PATCH", body: { quantidade: 5, minimo: 6, nome: "Ovos brancos" } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.dados.produto.quantidade, r.dados.produto.minimo, r.dados.produto.nome], [5, 6, "Ovos brancos"]);
  assert.equal((await bar(`/api/produtos/${ovos.id}`, { method: "PATCH", body: { nome: "tomate" } })).status, 409);
});

test("quanto comprar: opcional, definido pelo responsável e pode ser apagado", async () => {
  // Sem informar: fica vazio (o sistema não inventa número)
  const milho = (await bar("/api/produtos", { method: "POST", body: { nome: "Milho", unidade: "lata", quantidade: 1, minimo: 3 } })).dados.produto;
  assert.equal(milho.comprar, null);
  // Informado no cadastro
  const bacon = await bar("/api/produtos", { method: "POST", body: { nome: "Bacon", unidade: "kg", quantidade: 0, minimo: 2, comprar: 5 } });
  assert.equal(bacon.dados.produto.comprar, 5);
  // Definido depois
  let r = await bar(`/api/produtos/${milho.id}`, { method: "PATCH", body: { comprar: 12 } });
  assert.equal(r.dados.produto.comprar, 12);
  // Apagado
  r = await bar(`/api/produtos/${milho.id}`, { method: "PATCH", body: { comprar: null } });
  assert.equal(r.dados.produto.comprar, null);
  // Valores inválidos
  for (const comprar of [0, -2, "dez"]) {
    assert.equal((await bar(`/api/produtos/${milho.id}`, { method: "PATCH", body: { comprar } })).status, 400, String(comprar));
  }
  assert.ok((await bar("/api/produtos")).dados.produtos.every((p) => "comprar" in p));
});

test("lista vem em ordem alfabética", async () => {
  const nomes = (await bar("/api/produtos")).dados.produtos.map((p) => p.nome);
  assert.deepEqual(nomes, [...nomes].sort((a, b) => a.localeCompare(b, "pt-BR")));
});

test("remove produto", async () => {
  const tomate = (await bar("/api/produtos")).dados.produtos.find((p) => p.nome === "Tomate");
  assert.equal((await bar(`/api/produtos/${tomate.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await bar(`/api/produtos/${tomate.id}`, { method: "DELETE" })).status, 404);
});

test("trocar senha: exige a atual, desconecta os outros aparelhos e a antiga para de valer", async () => {
  assert.equal((await bar("/api/senha", { method: "POST", body: { atual: "errada123", nova: "nova-senha-1" } })).status, 403);
  assert.equal((await bar("/api/senha", { method: "POST", body: { atual: "senha-do-bar", nova: "curta" } })).status, 400);
  assert.equal((await bar("/api/senha", { method: "POST", body: { atual: "senha-do-bar", nova: "nova-senha-1" } })).status, 200);
  assert.equal((await bar("/api/sessao")).status, 200);       // quem trocou continua dentro
  assert.equal((await barFunc("/api/sessao")).status, 401);   // o outro celular sai
  assert.equal((await padaria("/api/sessao")).status, 200);   // outras contas não são afetadas
  assert.equal((await estranho("/api/login", { method: "POST", body: { email: "ze@bar.com", senha: "senha-do-bar" } })).status, 401);
  assert.equal((await estranho("/api/login", { method: "POST", body: { email: "ze@bar.com", senha: "nova-senha-1" } })).status, 200);
});

test("sair encerra a sessão de verdade", async () => {
  const antes = (await bar("/api/sessao")).status;
  const r = await bar("/api/logout", { method: "POST" });
  assert.equal(antes, 200);
  assert.match(r.set, /Max-Age=0/);
  assert.equal((await bar("/api/sessao")).status, 401);
});

test("a página é servida", async () => {
  const r = await fetch(BASE + "/");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Controle de Estoque/);
});

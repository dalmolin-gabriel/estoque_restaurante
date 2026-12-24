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

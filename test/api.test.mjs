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
let cookie = "";

async function req(caminho, { method = "GET", body, semCookie } = {}) {
  const r = await fetch(BASE + caminho, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie && !semCookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = r.headers.get("set-cookie");
  return { status: r.status, dados: await r.json().catch(() => null), set };
}

before(async () => {
  const opts = { stdio: "ignore", env: { ...process.env, NO_PROXY: "*", CI: "1" } };
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", pasta], opts);
  servidor = spawn("npx", ["wrangler", "dev", "--port", String(PORTA), "--ip", "127.0.0.1", "--persist-to", pasta,
    "--var", "APP_PASSWORD:senha-teste", "--var", "SESSION_SECRET:segredo-teste"], { ...opts, detached: true });
  for (let i = 0; i < 120; i++) {
    try { await fetch(BASE + "/api/sessao"); return; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  throw new Error("O servidor local não subiu");
});

after(() => {
  try { process.kill(-servidor.pid); } catch {}
  rmSync(pasta, { recursive: true, force: true });
});

test("sem senha, a API recusa", async () => {
  assert.equal((await req("/api/produtos")).status, 401);
  assert.equal((await req("/api/produtos", { method: "POST", body: { nome: "X" } })).status, 401);
});

test("cookie falsificado é recusado", async () => {
  const r = await fetch(BASE + "/api/produtos", { headers: { Cookie: `sessao=${Date.now() + 1e9}.assinaturafalsa` } });
  assert.equal(r.status, 401);
});

test("senha errada não entra", async () => {
  const r = await req("/api/login", { method: "POST", body: { senha: "errada" } });
  assert.equal(r.status, 401);
  assert.equal(r.dados.erro, "Senha incorreta.");
});

test("senha certa entra e libera a API", async () => {
  const r = await req("/api/login", { method: "POST", body: { senha: "senha-teste" } });
  assert.equal(r.status, 200);
  assert.match(r.set, /HttpOnly/);
  cookie = r.set.split(";")[0];
  assert.equal((await req("/api/sessao")).status, 200);
});

test("cadastra produto e não deixa repetir o nome", async () => {
  const r = await req("/api/produtos", { method: "POST", body: { nome: "  Ovos ", unidade: "un", quantidade: 30, minimo: 12 } });
  assert.equal(r.status, 201);
  assert.equal(r.dados.produto.nome, "Ovos");
  assert.equal(r.dados.produto.quantidade, 30);
  const dup = await req("/api/produtos", { method: "POST", body: { nome: "ovos", unidade: "un", quantidade: 1, minimo: 1 } });
  assert.equal(dup.status, 409);
});

test("recusa dados inválidos", async () => {
  for (const body of [
    { nome: "", quantidade: 1, minimo: 1 },
    { nome: "Sal", quantidade: -1, minimo: 1 },
    { nome: "Sal", quantidade: "dez", minimo: 1 },
    { nome: "Sal", unidade: "tonelada", quantidade: 1, minimo: 1 },
  ]) {
    assert.equal((await req("/api/produtos", { method: "POST", body })).status, 400, JSON.stringify(body));
  }
});

test("+/− mexe na quantidade e nunca fica negativa", async () => {
  const { dados } = await req("/api/produtos", { method: "POST", body: { nome: "Tomate", unidade: "kg", quantidade: 1, minimo: 3 } });
  const id = dados.produto.id;
  let r = await req(`/api/produtos/${id}/ajuste`, { method: "POST", body: { delta: 2.5 } });
  assert.equal(r.dados.produto.quantidade, 3.5);
  r = await req(`/api/produtos/${id}/ajuste`, { method: "POST", body: { delta: -10 } });
  assert.equal(r.dados.produto.quantidade, 0);
});

test("duas pessoas apertando + ao mesmo tempo: nenhuma alteração se perde", async () => {
  const { dados } = await req("/api/produtos", { method: "POST", body: { nome: "Arroz", unidade: "kg", quantidade: 0, minimo: 5 } });
  const id = dados.produto.id;
  await Promise.all(Array.from({ length: 10 }, () => req(`/api/produtos/${id}/ajuste`, { method: "POST", body: { delta: 1 } })));
  const lista = (await req("/api/produtos")).dados.produtos;
  assert.equal(lista.find((p) => p.id === id).quantidade, 10);
});

test("edita contagem, mínimo e nome", async () => {
  const lista = (await req("/api/produtos")).dados.produtos;
  const ovos = lista.find((p) => p.nome === "Ovos");
  const r = await req(`/api/produtos/${ovos.id}`, { method: "PATCH", body: { quantidade: 5, minimo: 6, nome: "Ovos brancos" } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.dados.produto.quantidade, r.dados.produto.minimo, r.dados.produto.nome], [5, 6, "Ovos brancos"]);
  const conflito = await req(`/api/produtos/${ovos.id}`, { method: "PATCH", body: { nome: "tomate" } });
  assert.equal(conflito.status, 409);
});

test("lista vem em ordem alfabética", async () => {
  const nomes = (await req("/api/produtos")).dados.produtos.map((p) => p.nome);
  assert.deepEqual(nomes, [...nomes].sort((a, b) => a.localeCompare(b, "pt-BR")));
});

test("remove produto", async () => {
  const tomate = (await req("/api/produtos")).dados.produtos.find((p) => p.nome === "Tomate");
  assert.equal((await req(`/api/produtos/${tomate.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await req(`/api/produtos/${tomate.id}`, { method: "DELETE" })).status, 404);
});

test("a página é servida", async () => {
  const r = await fetch(BASE + "/");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Estoque do Restaurante/);
});

test("sair apaga a sessão", async () => {
  const r = await req("/api/logout", { method: "POST" });
  assert.match(r.set, /Max-Age=0/);
});

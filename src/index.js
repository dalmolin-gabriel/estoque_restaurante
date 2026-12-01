// API do estoque. A página fica em /public e é servida pela Cloudflare;
// tudo que começa com /api/ passa por aqui.

const UNIDADES = ["un", "dz", "kg", "g", "L", "ml", "pct", "cx", "lata", "fardo"];
const SESSAO_DIAS = 30;
const COOKIE = "sessao";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    try {
      return await rotear(request, env, url);
    } catch (e) {
      if (e instanceof ErroUsuario) return json({ erro: e.message }, e.status);
      console.error(e);
      return json({ erro: "Algo deu errado no servidor. Tente de novo." }, 500);
    }
  },
};

class ErroUsuario extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function rotear(request, env, url) {
  const { pathname } = url;
  const metodo = request.method;

  if (!env.APP_PASSWORD) {
    throw new ErroUsuario("O sistema ainda não foi configurado: falta a senha APP_PASSWORD na Cloudflare.", 500);
  }
  await prepararBanco(env);

  if (pathname === "/api/login" && metodo === "POST") return login(request, env);
  if (pathname === "/api/logout" && metodo === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
  }

  if (!(await sessaoValida(request, env))) return json({ erro: "Entre com a senha." }, 401);

  if (pathname === "/api/sessao" && metodo === "GET") return json({ ok: true });

  if (pathname === "/api/produtos") {
    if (metodo === "GET") return listar(env);
    if (metodo === "POST") return criar(request, env);
  }

  const m = pathname.match(/^\/api\/produtos\/(\d+)(\/ajuste)?$/);
  if (m) {
    const id = Number(m[1]);
    if (m[2] && metodo === "POST") return ajustar(request, env, id);
    if (!m[2] && metodo === "PATCH") return editar(request, env, id);
    if (!m[2] && metodo === "DELETE") return remover(env, id);
  }

  return json({ erro: "Não encontrado." }, 404);
}

/* ---------- Banco ---------- */

// Cria a tabela se ela ainda não existir (primeira vez que o sistema roda).
let bancoPronto = null;
function prepararBanco(env) {
  bancoPronto ??= env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS produtos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
      unidade TEXT NOT NULL DEFAULT 'un',
      quantidade REAL NOT NULL DEFAULT 0 CHECK (quantidade >= 0),
      minimo REAL NOT NULL DEFAULT 0 CHECK (minimo >= 0),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
    )`
  ).run().catch((e) => { bancoPronto = null; throw e; });
  return bancoPronto;
}

/* ---------- Senha e sessão ---------- */

// SESSION_SECRET é opcional. Sem ele, a assinatura usa a própria senha:
// trocar a senha desconecta todo mundo, o que é o esperado.
const segredo = (env) => env.SESSION_SECRET || "estoque:" + env.APP_PASSWORD;

async function login(request, env) {
  const { senha } = await corpo(request);
  if (typeof senha !== "string" || !(await iguais(senha, env.APP_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 600)); // atrasa quem fica chutando senha
    throw new ErroUsuario("Senha incorreta.", 401);
  }
  const expira = Date.now() + SESSAO_DIAS * 864e5;
  const token = `${expira}.${await assinar(String(expira), segredo(env))}`;
  return json({ ok: true }, 200, {
    "Set-Cookie": `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSAO_DIAS * 86400}`,
  });
}

async function sessaoValida(request, env) {
  const cookies = request.headers.get("Cookie") || "";
  const token = cookies.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  if (!token) return false;
  const [expira, assinatura] = token.split(".");
  if (!expira || !assinatura || Number(expira) < Date.now()) return false;
  return iguais(assinatura, await assinar(expira, segredo(env)));
}

async function assinar(texto, segredo) {
  const enc = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", chave, enc.encode(texto));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Compara sem vazar pelo tempo de resposta quantos caracteres batem.
async function iguais(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let dif = 0;
  for (let i = 0; i < x.length; i++) dif |= x[i] ^ y[i];
  return dif === 0;
}

/* ---------- Produtos ---------- */

const COLUNAS = "id, nome, unidade, quantidade, minimo, atualizado_em";

async function listar(env) {
  const { results } = await env.DB.prepare(`SELECT ${COLUNAS} FROM produtos ORDER BY nome COLLATE NOCASE`).all();
  return json({ produtos: results });
}

async function criar(request, env) {
  const b = await corpo(request);
  const nome = validarNome(b.nome);
  const unidade = validarUnidade(b.unidade ?? "un");
  const quantidade = validarNumero(b.quantidade ?? 0, "Quantidade");
  const minimo = validarNumero(b.minimo ?? 0, "Mínimo");
  try {
    const p = await env.DB.prepare(
      `INSERT INTO produtos (nome, unidade, quantidade, minimo) VALUES (?, ?, ?, ?) RETURNING ${COLUNAS}`
    ).bind(nome, unidade, quantidade, minimo).first();
    return json({ produto: p }, 201);
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) throw new ErroUsuario(`${nome} já está cadastrado.`, 409);
    throw e;
  }
}

async function editar(request, env, id) {
  const b = await corpo(request);
  const campos = [], valores = [];
  if (b.nome !== undefined) { campos.push("nome = ?"); valores.push(validarNome(b.nome)); }
  if (b.unidade !== undefined) { campos.push("unidade = ?"); valores.push(validarUnidade(b.unidade)); }
  if (b.quantidade !== undefined) { campos.push("quantidade = ?"); valores.push(validarNumero(b.quantidade, "Quantidade")); }
  if (b.minimo !== undefined) { campos.push("minimo = ?"); valores.push(validarNumero(b.minimo, "Mínimo")); }
  if (!campos.length) throw new ErroUsuario("Nada para alterar.");
  try {
    const p = await env.DB.prepare(
      `UPDATE produtos SET ${campos.join(", ")}, atualizado_em = datetime('now') WHERE id = ? RETURNING ${COLUNAS}`
    ).bind(...valores, id).first();
    if (!p) throw new ErroUsuario("Produto não encontrado.", 404);
    return json({ produto: p });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) throw new ErroUsuario("Já existe outro produto com esse nome.", 409);
    throw e;
  }
}

// Soma ou tira uma quantidade. Feito direto no banco para que duas pessoas
// mexendo ao mesmo tempo não apaguem a alteração uma da outra.
async function ajustar(request, env, id) {
  const { delta } = await corpo(request);
  if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 1e6) {
    throw new ErroUsuario("Informe quanto somar ou tirar.");
  }
  const p = await env.DB.prepare(
    `UPDATE produtos SET quantidade = MAX(0, ROUND(quantidade + ?, 3)), atualizado_em = datetime('now')
     WHERE id = ? RETURNING ${COLUNAS}`
  ).bind(delta, id).first();
  if (!p) throw new ErroUsuario("Produto não encontrado.", 404);
  return json({ produto: p });
}

async function remover(env, id) {
  const r = await env.DB.prepare("DELETE FROM produtos WHERE id = ?").bind(id).run();
  if (!r.meta.changes) throw new ErroUsuario("Produto não encontrado.", 404);
  return json({ ok: true });
}

/* ---------- Validação ---------- */

function validarNome(v) {
  const nome = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!nome) throw new ErroUsuario("Escreva o nome do produto.");
  if (nome.length > 60) throw new ErroUsuario("Nome muito longo (máximo 60 letras).");
  return nome;
}

function validarUnidade(v) {
  if (!UNIDADES.includes(v)) throw new ErroUsuario("Unidade inválida.");
  return v;
}

function validarNumero(v, rotulo) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1e6) {
    throw new ErroUsuario(`${rotulo} precisa ser um número de 0 para cima.`);
  }
  return Math.round(v * 1000) / 1000;
}

async function corpo(request) {
  try {
    return (await request.json()) ?? {};
  } catch {
    throw new ErroUsuario("Pedido inválido.");
  }
}

function json(dados, status = 200, headers = {}) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

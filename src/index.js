// API do estoque. A página fica em /public e é servida pela Cloudflare;
// tudo que começa com /api/ passa por aqui.
//
// Cada estabelecimento cria uma conta (e-mail e senha) e tem o próprio
// estoque. Toda consulta de itens filtra pela conta de quem está logado.

const UNIDADES = ["un", "dz", "kg", "g", "L", "ml", "pct", "cx", "lata", "fardo"];
const SESSAO_DIAS = 30;
const COOKIE = "sessao";
const SENHA_MIN = 8;
const ITERACOES = 100000; // máximo que a Cloudflare permite para PBKDF2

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
  await prepararBanco(env);

  if (pathname === "/api/cadastro" && metodo === "POST") return cadastrar(request, env);
  if (pathname === "/api/login" && metodo === "POST") return login(request, env);
  if (pathname === "/api/logout" && metodo === "POST") return logout(request, env);

  const conta = await contaLogada(request, env);
  if (!conta) return json({ erro: "Entre com seu e-mail e senha." }, 401);

  if (pathname === "/api/sessao" && metodo === "GET") return json({ email: conta.email });
  if (pathname === "/api/senha" && metodo === "POST") return trocarSenha(request, env, conta);

  if (pathname === "/api/produtos") {
    if (metodo === "GET") return listar(env, conta);
    if (metodo === "POST") return criar(request, env, conta);
  }

  const m = pathname.match(/^\/api\/produtos\/(\d+)(\/ajuste)?$/);
  if (m) {
    const id = Number(m[1]);
    if (m[2] && metodo === "POST") return ajustar(request, env, conta, id);
    if (!m[2] && metodo === "PATCH") return editar(request, env, conta, id);
    if (!m[2] && metodo === "DELETE") return remover(env, conta, id);
  }

  return json({ erro: "Não encontrado." }, 404);
}

/* ---------- Banco ---------- */

// Cria as tabelas se ainda não existirem (primeira vez que o sistema roda).
let bancoPronto = null;
function prepararBanco(env) {
  bancoPronto ??= env.DB.batch(
    [
      `CREATE TABLE IF NOT EXISTS contas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        senha_hash TEXT NOT NULL,
        criado_em TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS sessoes (
        token_hash TEXT PRIMARY KEY,
        conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
        expira INTEGER NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS sessoes_conta ON sessoes (conta_id)",
      `CREATE TABLE IF NOT EXISTS itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
        nome TEXT NOT NULL COLLATE NOCASE,
        unidade TEXT NOT NULL DEFAULT 'un',
        quantidade REAL NOT NULL DEFAULT 0 CHECK (quantidade >= 0),
        minimo REAL NOT NULL DEFAULT 0 CHECK (minimo >= 0),
        comprar REAL CHECK (comprar > 0),
        atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (conta_id, nome)
      )`,
    ].map((sql) => env.DB.prepare(sql))
  )
    .then(() => adicionarColuna(env, "itens", "comprar", "REAL CHECK (comprar > 0)"))
    .then(() => adicionarColuna(env, "itens", "preco_centavos", "INTEGER CHECK (preco_centavos >= 0)"))
    .then(() => adicionarColuna(env, "itens", "codigo", "TEXT"))
    .then(() => env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS itens_codigo ON itens (conta_id, codigo)").run())
    .catch((e) => { bancoPronto = null; throw e; });
  return bancoPronto;
}

// Bancos criados antes de uma coluna existir ganham a coluna aqui.
async function adicionarColuna(env, tabela, coluna, tipo) {
  const { results } = await env.DB.prepare(`PRAGMA table_info(${tabela})`).all();
  if (!results.some((c) => c.name === coluna)) {
    await env.DB.prepare(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${tipo}`).run();
  }
}

/* ---------- Contas e sessões ---------- */
// A senha fica guardada só como "hash" (não dá para ler de volta).
// A sessão é um código aleatório no cookie; no banco fica só o hash dele.

async function cadastrar(request, env) {
  const { email: e, senha } = await corpo(request);
  const email = validarEmail(e);
  validarSenha(senha);
  let conta;
  try {
    conta = await env.DB.prepare("INSERT INTO contas (email, senha_hash) VALUES (?, ?) RETURNING id, email")
      .bind(email, await gerarHash(senha)).first();
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) throw new ErroUsuario("Esse e-mail já tem conta. Entre com ele.", 409);
    throw err;
  }
  return json({ email: conta.email }, 201, { "Set-Cookie": await novaSessao(env, conta.id) });
}

async function login(request, env) {
  const { email, senha } = await corpo(request);
  const conta = typeof email === "string"
    ? await env.DB.prepare("SELECT id, email, senha_hash FROM contas WHERE email = ?").bind(email.trim().toLowerCase()).first()
    : null;
  // Confere a senha mesmo quando o e-mail não existe, para não dar pistas pelo tempo de resposta.
  const ok = await conferirSenha(typeof senha === "string" ? senha : "", conta?.senha_hash ?? HASH_FALSO);
  if (!conta || !ok) {
    await new Promise((r) => setTimeout(r, 600)); // atrasa quem fica chutando senha
    throw new ErroUsuario("E-mail ou senha incorretos.", 401);
  }
  await env.DB.prepare("DELETE FROM sessoes WHERE expira < ?").bind(Date.now()).run();
  return json({ email: conta.email }, 200, { "Set-Cookie": await novaSessao(env, conta.id) });
}

async function logout(request, env) {
  const token = lerCookie(request);
  if (token) await env.DB.prepare("DELETE FROM sessoes WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
}

async function trocarSenha(request, env, conta) {
  const { atual, nova } = await corpo(request);
  const { senha_hash } = await env.DB.prepare("SELECT senha_hash FROM contas WHERE id = ?").bind(conta.id).first();
  if (typeof atual !== "string" || !(await conferirSenha(atual, senha_hash))) {
    await new Promise((r) => setTimeout(r, 600));
    throw new ErroUsuario("A senha atual está errada.", 403);
  }
  validarSenha(nova);
  // Troca a senha e derruba todas as sessões da conta (outros aparelhos precisam entrar de novo).
  await env.DB.batch([
    env.DB.prepare("UPDATE contas SET senha_hash = ? WHERE id = ?").bind(await gerarHash(nova), conta.id),
    env.DB.prepare("DELETE FROM sessoes WHERE conta_id = ?").bind(conta.id),
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": await novaSessao(env, conta.id) });
}

async function contaLogada(request, env) {
  const token = lerCookie(request);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT c.id, c.email FROM sessoes s JOIN contas c ON c.id = s.conta_id
     WHERE s.token_hash = ? AND s.expira > ?`
  ).bind(await sha256(token), Date.now()).first();
}

async function novaSessao(env, contaId) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("INSERT INTO sessoes (token_hash, conta_id, expira) VALUES (?, ?, ?)")
    .bind(await sha256(token), contaId, Date.now() + SESSAO_DIAS * 864e5).run();
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSAO_DIAS * 86400}`;
}

function lerCookie(request) {
  const cookies = request.headers.get("Cookie") || "";
  return cookies.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) || null;
}

async function gerarHash(senha) {
  const sal = base64url(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2$${ITERACOES}$${sal}$${await derivar(senha, sal, ITERACOES)}`;
}

const HASH_FALSO = `pbkdf2$${ITERACOES}$sal-falso$nada`;

async function conferirSenha(senha, guardado) {
  const [, iter, sal, hash] = String(guardado).split("$");
  return iguais(await derivar(senha, sal, Number(iter)), hash);
}

async function derivar(senha, sal, iteracoes) {
  const enc = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", enc.encode(senha), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(sal), iterations: iteracoes }, chave, 256);
  return base64url(new Uint8Array(bits));
}

async function sha256(texto) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto))));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Compara sem vazar pelo tempo de resposta quantos caracteres batem.
async function iguais(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let dif = 0;
  for (let i = 0; i < x.length; i++) dif |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return dif === 0;
}

/* ---------- Itens do estoque (sempre da conta logada) ---------- */

// comprar: quanto o responsável quer comprar quando o item chega no mínimo (opcional).
// preco_centavos: preço de venda em centavos (opcional). codigo: código de barras (opcional).
const COLUNAS = "id, nome, unidade, quantidade, minimo, comprar, preco_centavos, codigo, atualizado_em";

async function listar(env, conta) {
  const { results } = await env.DB.prepare(`SELECT ${COLUNAS} FROM itens WHERE conta_id = ? ORDER BY nome COLLATE NOCASE`)
    .bind(conta.id).all();
  return json({ produtos: results });
}

async function criar(request, env, conta) {
  const b = await corpo(request);
  const nome = validarNome(b.nome);
  const unidade = validarUnidade(b.unidade ?? "un");
  const quantidade = validarNumero(b.quantidade ?? 0, "Quantidade");
  const minimo = validarNumero(b.minimo ?? 0, "Mínimo");
  const comprar = validarComprar(b.comprar ?? null);
  const preco = validarPreco(b.preco_centavos ?? null);
  const codigo = validarCodigo(b.codigo ?? null);
  if (codigo) await codigoLivre(env, conta, codigo, null);
  try {
    const p = await env.DB.prepare(
      `INSERT INTO itens (conta_id, nome, unidade, quantidade, minimo, comprar, preco_centavos, codigo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${COLUNAS}`
    ).bind(conta.id, nome, unidade, quantidade, minimo, comprar, preco, codigo).first();
    return json({ produto: p }, 201);
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) throw new ErroUsuario(`${nome} já está cadastrado.`, 409);
    throw e;
  }
}

async function editar(request, env, conta, id) {
  const b = await corpo(request);
  const campos = [], valores = [];
  if (b.nome !== undefined) { campos.push("nome = ?"); valores.push(validarNome(b.nome)); }
  if (b.unidade !== undefined) { campos.push("unidade = ?"); valores.push(validarUnidade(b.unidade)); }
  if (b.quantidade !== undefined) { campos.push("quantidade = ?"); valores.push(validarNumero(b.quantidade, "Quantidade")); }
  if (b.minimo !== undefined) { campos.push("minimo = ?"); valores.push(validarNumero(b.minimo, "Mínimo")); }
  if (b.comprar !== undefined) { campos.push("comprar = ?"); valores.push(validarComprar(b.comprar)); }
  if (b.preco_centavos !== undefined) { campos.push("preco_centavos = ?"); valores.push(validarPreco(b.preco_centavos)); }
  if (b.codigo !== undefined) {
    const codigo = validarCodigo(b.codigo);
    if (codigo) await codigoLivre(env, conta, codigo, id);
    campos.push("codigo = ?"); valores.push(codigo);
  }
  if (!campos.length) throw new ErroUsuario("Nada para alterar.");
  try {
    const p = await env.DB.prepare(
      `UPDATE itens SET ${campos.join(", ")}, atualizado_em = datetime('now')
       WHERE id = ? AND conta_id = ? RETURNING ${COLUNAS}`
    ).bind(...valores, id, conta.id).first();
    if (!p) throw new ErroUsuario("Produto não encontrado.", 404);
    return json({ produto: p });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) throw new ErroUsuario("Já existe outro produto com esse nome.", 409);
    throw e;
  }
}

// Soma ou tira uma quantidade. Feito direto no banco para que duas pessoas
// mexendo ao mesmo tempo não apaguem a alteração uma da outra.
async function ajustar(request, env, conta, id) {
  const { delta } = await corpo(request);
  if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 1e6) {
    throw new ErroUsuario("Informe quanto somar ou tirar.");
  }
  const p = await env.DB.prepare(
    `UPDATE itens SET quantidade = MAX(0, ROUND(quantidade + ?, 3)), atualizado_em = datetime('now')
     WHERE id = ? AND conta_id = ? RETURNING ${COLUNAS}`
  ).bind(delta, id, conta.id).first();
  if (!p) throw new ErroUsuario("Produto não encontrado.", 404);
  return json({ produto: p });
}

// Um código de barras só pode estar em um produto da conta.
async function codigoLivre(env, conta, codigo, idAtual) {
  const dono = await env.DB.prepare("SELECT id, nome FROM itens WHERE conta_id = ? AND codigo = ?").bind(conta.id, codigo).first();
  if (dono && dono.id !== idAtual) throw new ErroUsuario(`Esse código de barras já está em ${dono.nome}.`, 409);
}

async function remover(env, conta, id) {
  const r = await env.DB.prepare("DELETE FROM itens WHERE id = ? AND conta_id = ?").bind(id, conta.id).run();
  if (!r.meta.changes) throw new ErroUsuario("Produto não encontrado.", 404);
  return json({ ok: true });
}

/* ---------- Validação ---------- */

function validarEmail(v) {
  const email = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
    throw new ErroUsuario("Digite um e-mail válido.");
  }
  return email;
}

function validarSenha(senha) {
  if (typeof senha !== "string" || senha.length < SENHA_MIN) {
    throw new ErroUsuario(`A senha precisa ter pelo menos ${SENHA_MIN} caracteres.`);
  }
  if (senha.length > 200) throw new ErroUsuario("Senha muito longa.");
}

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

// Vazio (null) quer dizer "ninguém definiu quanto comprar".
function validarComprar(v) {
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 1e6) {
    throw new ErroUsuario("Quanto comprar precisa ser um número maior que 0, ou ficar em branco.");
  }
  return Math.round(v * 1000) / 1000;
}

// Preço em centavos inteiros (R$ 3,50 = 350). Vazio (null) = sem preço.
function validarPreco(v) {
  if (v === null) return null;
  if (!Number.isInteger(v) || v < 0 || v > 100000000) throw new ErroUsuario("Preço inválido.");
  return v;
}

// Código de barras: sem espaços no meio. Vazio vira null.
function validarCodigo(v) {
  if (v === null) return null;
  if (typeof v !== "string") throw new ErroUsuario("Código de barras inválido.");
  const c = v.trim();
  if (!c) return null;
  if (c.length > 64 || !/^[\x21-\x7e]+$/.test(c)) throw new ErroUsuario("Código de barras inválido.");
  return c;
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

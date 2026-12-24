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
      if (e instanceof ErroUsuario) return json({ erro: e.message, ...e.extra }, e.status);
      console.error(e);
      return json({ erro: "Algo deu errado no servidor. Tente de novo." }, 500);
    }
  },
};

class ErroUsuario extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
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

  const m = pathname.match(/^\/api\/produtos\/(\d+)$/);
  if (m) {
    const id = Number(m[1]);
    if (metodo === "PATCH") return editar(request, env, conta, id);
    if (metodo === "DELETE") return remover(env, conta, id);
  }

  if (pathname === "/api/vendas") {
    if (metodo === "GET") return listarVendas(env, conta, url);
    if (metodo === "POST") return vender(request, env, conta);
  }
  if (pathname === "/api/entradas") {
    if (metodo === "GET") return listarEntradas(env, conta);
    if (metodo === "POST") return receber(request, env, conta);
  }
  if (pathname === "/api/perdas") {
    if (metodo === "GET") return listarPerdas(env, conta, url);
    if (metodo === "POST") return perder(request, env, conta);
  }
  const c = pathname.match(/^\/api\/(vendas|entradas|perdas)\/([0-9a-f-]{36})\/cancelar$/);
  if (c && metodo === "POST") return cancelar(env, conta, MOVIMENTOS[c[1]], c[2]);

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
      // Vendas e entradas de mercadoria. Cada linha guarda nome, unidade (e preço) do
      // momento, para o histórico não mudar se o produto for editado ou apagado.
      `CREATE TABLE IF NOT EXISTS vendas (
        id TEXT PRIMARY KEY,
        conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
        criada_em TEXT NOT NULL,
        pagamento TEXT NOT NULL,
        total_centavos INTEGER NOT NULL,
        cancelada_em TEXT
      )`,
      "CREATE INDEX IF NOT EXISTS vendas_conta ON vendas (conta_id, criada_em)",
      `CREATE TABLE IF NOT EXISTS venda_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venda_id TEXT NOT NULL REFERENCES vendas(id) ON DELETE CASCADE,
        item_id INTEGER,
        nome TEXT NOT NULL,
        unidade TEXT NOT NULL,
        quantidade REAL NOT NULL,
        preco_centavos INTEGER NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS venda_itens_venda ON venda_itens (venda_id)",
      `CREATE TABLE IF NOT EXISTS entradas (
        id TEXT PRIMARY KEY,
        conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
        criada_em TEXT NOT NULL,
        cancelada_em TEXT
      )`,
      "CREATE INDEX IF NOT EXISTS entradas_conta ON entradas (conta_id, criada_em)",
      `CREATE TABLE IF NOT EXISTS entrada_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entrada_id TEXT NOT NULL REFERENCES entradas(id) ON DELETE CASCADE,
        item_id INTEGER,
        nome TEXT NOT NULL,
        unidade TEXT NOT NULL,
        quantidade REAL NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS entrada_itens_entrada ON entrada_itens (entrada_id)",
      // Perdas: o que saiu do estoque sem ser vendido (venceu, quebrou, sumiu, consumo próprio).
      `CREATE TABLE IF NOT EXISTS perdas (
        id TEXT PRIMARY KEY,
        conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
        criada_em TEXT NOT NULL,
        motivo TEXT NOT NULL,
        cancelada_em TEXT
      )`,
      "CREATE INDEX IF NOT EXISTS perdas_conta ON perdas (conta_id, criada_em)",
      `CREATE TABLE IF NOT EXISTS perda_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        perda_id TEXT NOT NULL REFERENCES perdas(id) ON DELETE CASCADE,
        item_id INTEGER,
        nome TEXT NOT NULL,
        unidade TEXT NOT NULL,
        quantidade REAL NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS perda_itens_perda ON perda_itens (perda_id)",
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
  const inserir = env.DB.prepare(
    `INSERT INTO itens (conta_id, nome, unidade, quantidade, minimo, comprar, preco_centavos, codigo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${COLUNAS}`
  ).bind(conta.id, nome, unidade, quantidade, minimo, comprar, preco, codigo);
  try {
    // A quantidade inicial é sempre uma compra registrada, no mesmo lote
    // (ou entra o produto e a compra, ou nada). O estoque nunca muda sem registro.
    if (quantidade > 0) {
      const id = crypto.randomUUID();
      const [res] = await env.DB.batch([
        inserir,
        env.DB.prepare("INSERT INTO entradas (id, conta_id, criada_em) VALUES (?, ?, ?)").bind(id, conta.id, new Date().toISOString()),
        env.DB.prepare(
          `INSERT INTO entrada_itens (entrada_id, item_id, nome, unidade, quantidade)
           VALUES (?, (SELECT id FROM itens WHERE conta_id = ? AND nome = ?), ?, ?, ?)`
        ).bind(id, conta.id, nome, nome, unidade, quantidade),
      ]);
      return json({ produto: res.results[0] }, 201);
    }
    return json({ produto: await inserir.first() }, 201);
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
  if (b.quantidade !== undefined) throw new ErroUsuario("A quantidade só muda por venda, compra ou perda.");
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

/* ---------- Vendas e entradas de mercadoria ---------- */
// Tudo de uma venda (ou entrada) vai num único lote do banco, que funciona como
// transação: ou entra tudo, ou nada. A coluna quantidade não aceita valor negativo,
// então se duas vendas ao mesmo tempo passarem do estoque, a segunda é desfeita inteira.

const PAGAMENTOS = ["dinheiro", "pix", "debito", "credito"];
const MOTIVOS = ["venceu", "quebrou", "sumiu", "consumo"];
const MOVIMENTOS = {
  perdas: { tabela: "perdas", itens: "perda_itens", chave: "perda_id", sinal: -1, nome: "perda", nomeCampo: "perda" },
  vendas: { tabela: "vendas", itens: "venda_itens", chave: "venda_id", sinal: -1, nome: "venda", nomeCampo: "venda" },
  entradas: { tabela: "entradas", itens: "entrada_itens", chave: "entrada_id", sinal: 1, nome: "compra", nomeCampo: "entrada" },
};
const SOMAR = `UPDATE itens SET quantidade = ROUND(quantidade + ?, 3), atualizado_em = datetime('now')
  WHERE id = ? AND conta_id = ?`;

async function vender(request, env, conta) {
  const b = await corpo(request);
  if (!PAGAMENTOS.includes(b.pagamento)) throw new ErroUsuario("Escolha a forma de pagamento.");
  const linhas = await lerLinhas(env, conta, b.itens);
  const semPreco = linhas.find((l) => l.produto.preco_centavos === null);
  if (semPreco) throw new ErroUsuario(`${semPreco.produto.nome} não tem preço. Coloque o preço antes de vender.`);
  recusarSeFaltar(linhas);

  const itens = linhas.map((l) => ({
    item_id: l.produto.id, nome: l.produto.nome, unidade: l.produto.unidade,
    quantidade: l.quantidade, preco_centavos: l.produto.preco_centavos,
  }));
  const venda = {
    id: crypto.randomUUID(), criada_em: new Date().toISOString(), pagamento: b.pagamento,
    total_centavos: itens.reduce((t, i) => t + Math.round(i.quantidade * i.preco_centavos), 0),
    cancelada_em: null, itens,
  };
  const produtos = await gravar(env, conta, linhas, -1, [
    env.DB.prepare("INSERT INTO vendas (id, conta_id, criada_em, pagamento, total_centavos) VALUES (?, ?, ?, ?, ?)")
      .bind(venda.id, conta.id, venda.criada_em, venda.pagamento, venda.total_centavos),
    ...itens.map((i) => env.DB.prepare(
      "INSERT INTO venda_itens (venda_id, item_id, nome, unidade, quantidade, preco_centavos) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(venda.id, i.item_id, i.nome, i.unidade, i.quantidade, i.preco_centavos)),
  ]);
  return json({ venda, produtos }, 201);
}

async function perder(request, env, conta) {
  const b = await corpo(request);
  if (!MOTIVOS.includes(b.motivo)) throw new ErroUsuario("Escolha o motivo da perda.");
  const linhas = await lerLinhas(env, conta, b.itens);
  recusarSeFaltar(linhas, "a perda é de");
  const itens = linhas.map((l) => ({ item_id: l.produto.id, nome: l.produto.nome, unidade: l.produto.unidade, quantidade: l.quantidade }));
  const perda = { id: crypto.randomUUID(), criada_em: new Date().toISOString(), motivo: b.motivo, cancelada_em: null, itens };
  const produtos = await gravar(env, conta, linhas, -1, [
    env.DB.prepare("INSERT INTO perdas (id, conta_id, criada_em, motivo) VALUES (?, ?, ?, ?)").bind(perda.id, conta.id, perda.criada_em, perda.motivo),
    ...itens.map((i) => env.DB.prepare(
      "INSERT INTO perda_itens (perda_id, item_id, nome, unidade, quantidade) VALUES (?, ?, ?, ?, ?)"
    ).bind(perda.id, i.item_id, i.nome, i.unidade, i.quantidade)),
  ], "a perda é de");
  return json({ perda, produtos }, 201);
}

async function listarPerdas(env, conta, url) {
  const de = lerData(url.searchParams.get("de"));
  const ate = lerData(url.searchParams.get("ate"));
  const filtro = "FROM perdas WHERE conta_id = ? AND criada_em >= ? AND criada_em < ?";
  const [perdas, itens] = await env.DB.batch([
    env.DB.prepare(`SELECT id, criada_em, motivo, cancelada_em ${filtro} ORDER BY criada_em DESC, rowid DESC LIMIT 500`).bind(conta.id, de, ate),
    env.DB.prepare(`SELECT perda_id, item_id, nome, unidade, quantidade FROM perda_itens
      WHERE perda_id IN (SELECT id ${filtro}) ORDER BY id`).bind(conta.id, de, ate),
  ]);
  return json({ perdas: juntarItens(perdas.results, itens.results, "perda_id") });
}

async function receber(request, env, conta) {
  const b = await corpo(request);
  const linhas = await lerLinhas(env, conta, b.itens);
  const itens = linhas.map((l) => ({ item_id: l.produto.id, nome: l.produto.nome, unidade: l.produto.unidade, quantidade: l.quantidade }));
  const entrada = { id: crypto.randomUUID(), criada_em: new Date().toISOString(), cancelada_em: null, itens };
  const produtos = await gravar(env, conta, linhas, 1, [
    env.DB.prepare("INSERT INTO entradas (id, conta_id, criada_em) VALUES (?, ?, ?)").bind(entrada.id, conta.id, entrada.criada_em),
    ...itens.map((i) => env.DB.prepare(
      "INSERT INTO entrada_itens (entrada_id, item_id, nome, unidade, quantidade) VALUES (?, ?, ?, ?, ?)"
    ).bind(entrada.id, i.item_id, i.nome, i.unidade, i.quantidade)),
  ]);
  return json({ entrada, produtos }, 201);
}

// Grava o registro e mexe no estoque no mesmo lote. Devolve os produtos atualizados.
async function gravar(env, conta, linhas, sinal, registro, acao) {
  const mexer = linhas.map((l) =>
    env.DB.prepare(`${SOMAR} RETURNING ${COLUNAS}`).bind(sinal * l.quantidade, l.produto.id, conta.id));
  try {
    const res = await env.DB.batch([...registro, ...mexer]);
    return res.slice(registro.length).map((r) => r.results[0]);
  } catch (e) {
    if (!String(e.message).includes("CHECK")) throw e;
    // Outra venda passou na frente: confere de novo para dizer o que falta.
    recusarSeFaltar(await lerLinhas(env, conta, linhas.map((l) => ({ id: l.produto.id, quantidade: l.quantidade }))), acao);
    throw new ErroUsuario("O estoque mudou enquanto você registrava. Tente de novo.", 409);
  }
}

// Confere o pedido: soma produtos repetidos e busca cada um na conta logada.
async function lerLinhas(env, conta, itens) {
  if (!Array.isArray(itens) || !itens.length) throw new ErroUsuario("Adicione pelo menos um produto.");
  if (itens.length > 200) throw new ErroUsuario("Produtos demais de uma vez.");
  const soma = new Map();
  for (const l of itens) {
    if (!l || !Number.isInteger(l.id)) throw new ErroUsuario("Pedido inválido.");
    const q = l.quantidade;
    if (typeof q !== "number" || !Number.isFinite(q) || q <= 0 || q > 1e6) {
      throw new ErroUsuario("A quantidade precisa ser maior que 0.");
    }
    soma.set(l.id, (soma.get(l.id) ?? 0) + q);
  }
  const ids = [...soma.keys()];
  const { results } = await env.DB.prepare(
    `SELECT ${COLUNAS} FROM itens WHERE conta_id = ? AND id IN (${ids.map(() => "?").join(", ")})`
  ).bind(conta.id, ...ids).all();
  if (results.length !== ids.length) throw new ErroUsuario("Produto não encontrado.", 404);
  const porId = new Map(results.map((p) => [p.id, p]));
  return ids.map((id) => {
    const quantidade = Math.round(soma.get(id) * 1000) / 1000;
    if (quantidade <= 0) throw new ErroUsuario("A quantidade precisa ser maior que 0.");
    return { produto: porId.get(id), quantidade };
  });
}

function recusarSeFaltar(linhas, acao = "a venda pede") {
  const faltando = linhas
    .filter((l) => l.produto.quantidade < l.quantidade)
    .map((l) => ({ id: l.produto.id, nome: l.produto.nome, unidade: l.produto.unidade, tem: l.produto.quantidade, pede: l.quantidade }));
  if (!faltando.length) return;
  const f = faltando[0];
  throw new ErroUsuario(`${f.nome}: só tem ${numero(f.tem)} ${f.unidade} no estoque (${acao} ${numero(f.pede)}).`, 409, { faltando });
}

async function listarVendas(env, conta, url) {
  const de = lerData(url.searchParams.get("de"));
  const ate = lerData(url.searchParams.get("ate"));
  const filtro = "FROM vendas WHERE conta_id = ? AND criada_em >= ? AND criada_em < ?";
  const [vendas, itens] = await env.DB.batch([
    env.DB.prepare(`SELECT id, criada_em, pagamento, total_centavos, cancelada_em ${filtro}
      ORDER BY criada_em DESC, rowid DESC LIMIT 500`).bind(conta.id, de, ate),
    env.DB.prepare(`SELECT venda_id, item_id, nome, unidade, quantidade, preco_centavos FROM venda_itens
      WHERE venda_id IN (SELECT id ${filtro}) ORDER BY id`).bind(conta.id, de, ate),
  ]);
  const lista = juntarItens(vendas.results, itens.results, "venda_id");
  const resumo = { total: 0, dinheiro: 0, pix: 0, debito: 0, credito: 0 };
  for (const v of lista) {
    if (v.cancelada_em) continue;
    resumo.total += v.total_centavos;
    resumo[v.pagamento] += v.total_centavos;
  }
  return json({ vendas: lista, resumo });
}

async function listarEntradas(env, conta) {
  const recentes = "SELECT id FROM entradas WHERE conta_id = ? ORDER BY criada_em DESC, rowid DESC LIMIT 30";
  const [entradas, itens] = await env.DB.batch([
    env.DB.prepare(`SELECT id, criada_em, cancelada_em FROM entradas WHERE id IN (${recentes})
      ORDER BY criada_em DESC, rowid DESC`).bind(conta.id),
    env.DB.prepare(`SELECT entrada_id, item_id, nome, unidade, quantidade FROM entrada_itens
      WHERE entrada_id IN (${recentes}) ORDER BY id`).bind(conta.id),
  ]);
  return json({ entradas: juntarItens(entradas.results, itens.results, "entrada_id") });
}

function juntarItens(registros, itens, chave) {
  const porId = new Map(registros.map((r) => [r.id, { ...r, itens: [] }]));
  for (const { [chave]: id, ...item } of itens) porId.get(id)?.itens.push(item);
  return [...porId.values()];
}

// Cancelar devolve (venda) ou tira (entrada) do estoque, uma vez só: as mudanças no
// estoque só valem se o registro ainda não estiver cancelado, e a marcação vem por último.
async function cancelar(env, conta, mov, id) {
  const reg = await env.DB.prepare(`SELECT cancelada_em FROM ${mov.tabela} WHERE id = ? AND conta_id = ?`).bind(id, conta.id).first();
  if (!reg) throw new ErroUsuario(`${mov.nome[0].toUpperCase()}${mov.nome.slice(1)} não encontrada.`, 404);
  const jaCancelada = new ErroUsuario(`Essa ${mov.nome} já foi cancelada.`, 409);
  if (reg.cancelada_em) throw jaCancelada;

  const { results: itens } = await env.DB.prepare(
    `SELECT item_id, nome, unidade, quantidade FROM ${mov.itens} WHERE ${mov.chave} = ? AND item_id IS NOT NULL`
  ).bind(id).all();
  const desfazer = -mov.sinal;
  if (desfazer < 0) {
    // Tirar do estoque: não pode deixar negativo (a mercadoria já foi vendida).
    const { results: atuais } = await env.DB.prepare(`SELECT id, quantidade FROM itens WHERE conta_id = ?`).bind(conta.id).all();
    const qtd = new Map(atuais.map((p) => [p.id, p.quantidade]));
    const falta = itens.find((i) => qtd.has(i.item_id) && qtd.get(i.item_id) < i.quantidade);
    if (falta) throw new ErroUsuario(semEstoqueParaCancelar(falta, qtd.get(falta.item_id)), 409);
  }
  const ainda = `AND EXISTS (SELECT 1 FROM ${mov.tabela} WHERE id = ? AND conta_id = ? AND cancelada_em IS NULL)`;
  const agora = new Date().toISOString();
  let res;
  try {
    res = await env.DB.batch([
      ...itens.map((i) => env.DB.prepare(`${SOMAR} ${ainda} RETURNING ${COLUNAS}`)
        .bind(desfazer * i.quantidade, i.item_id, conta.id, id, conta.id)),
      env.DB.prepare(`UPDATE ${mov.tabela} SET cancelada_em = ? WHERE id = ? AND conta_id = ? AND cancelada_em IS NULL`)
        .bind(agora, id, conta.id),
    ]);
  } catch (e) {
    if (!String(e.message).includes("CHECK")) throw e;
    throw new ErroUsuario("Não dá para cancelar: parte dessa mercadoria já foi vendida.", 409);
  }
  if (!res.at(-1).meta.changes) throw jaCancelada;
  const produtos = res.slice(0, -1).flatMap((r) => r.results);
  return json({ [mov.nomeCampo]: { id, cancelada_em: agora }, produtos });
}

function semEstoqueParaCancelar(item, tem) {
  return `Não dá para cancelar: ${item.nome} só tem ${numero(tem)} ${item.unidade} no estoque ` +
    `e a compra foi de ${numero(item.quantidade)}. Parte já foi vendida.`;
}

function lerData(v) {
  const d = new Date(v ?? "");
  if (!v || Number.isNaN(d.getTime())) throw new ErroUsuario("Período inválido.");
  return d.toISOString();
}

function numero(n) {
  return n.toLocaleString("pt-BR", { maximumFractionDigits: 3, useGrouping: false });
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

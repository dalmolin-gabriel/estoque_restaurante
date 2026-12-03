-- Mesmo esquema que src/index.js cria sozinho na primeira requisição.
CREATE TABLE IF NOT EXISTS contas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  senha_hash TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash TEXT PRIMARY KEY,
  conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
  expira INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessoes_conta ON sessoes (conta_id);
CREATE TABLE IF NOT EXISTS itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conta_id INTEGER NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
  nome TEXT NOT NULL COLLATE NOCASE,
  unidade TEXT NOT NULL DEFAULT 'un',
  quantidade REAL NOT NULL DEFAULT 0 CHECK (quantidade >= 0),
  minimo REAL NOT NULL DEFAULT 0 CHECK (minimo >= 0),
  comprar REAL CHECK (comprar > 0),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (conta_id, nome)
);

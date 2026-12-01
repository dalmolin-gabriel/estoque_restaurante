CREATE TABLE produtos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
  unidade TEXT NOT NULL DEFAULT 'un',
  quantidade REAL NOT NULL DEFAULT 0 CHECK (quantidade >= 0),
  minimo REAL NOT NULL DEFAULT 0 CHECK (minimo >= 0),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

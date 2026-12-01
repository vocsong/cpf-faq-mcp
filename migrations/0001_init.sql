-- CPF FAQ & Official Knowledge Corpus schema (D1 + FTS5)

CREATE TABLE IF NOT EXISTS docs (
  doc_num INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  doc_type TEXT NOT NULL,
  audience TEXT NOT NULL,
  category TEXT NOT NULL,
  subcategory TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  content_md TEXT NOT NULL,
  snippet TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  last_modified TEXT NOT NULL DEFAULT '',
  scraped_at TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0,
  links_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_docs_audience ON docs(audience);
CREATE INDEX IF NOT EXISTS idx_docs_category ON docs(category);
CREATE INDEX IF NOT EXISTS idx_docs_doc_type ON docs(doc_type);
CREATE INDEX IF NOT EXISTS idx_docs_last_modified ON docs(last_modified DESC);
CREATE INDEX IF NOT EXISTS idx_docs_audience_category ON docs(audience, category);

CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  title,
  category,
  subcategory,
  content_md,
  content='docs',
  content_rowid='doc_num',
  tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS docs_ai AFTER INSERT ON docs BEGIN
  INSERT INTO docs_fts(rowid, title, category, subcategory, content_md)
  VALUES (new.doc_num, new.title, new.category, new.subcategory, new.content_md);
END;

CREATE TRIGGER IF NOT EXISTS docs_ad AFTER DELETE ON docs BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, title, category, subcategory, content_md)
  VALUES ('delete', old.doc_num, old.title, old.category, old.subcategory, old.content_md);
END;

CREATE TRIGGER IF NOT EXISTS docs_au AFTER UPDATE ON docs BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, title, category, subcategory, content_md)
  VALUES ('delete', old.doc_num, old.title, old.category, old.subcategory, old.content_md);
  INSERT INTO docs_fts(rowid, title, category, subcategory, content_md)
  VALUES (new.doc_num, new.title, new.category, new.subcategory, new.content_md);
END;

CREATE TABLE IF NOT EXISTS corpus_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

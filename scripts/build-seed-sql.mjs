import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const SEED_DIR = path.join(DATA_DIR, "seed");
const CORPUS_PATH = path.join(DATA_DIR, "corpus.json");

function sqlStr(val) {
  return "'" + String(val ?? "").replace(/'/g, "''") + "'";
}

function buildSeedFiles() {
  if (!fs.existsSync(CORPUS_PATH)) {
    throw new Error(`Missing ${CORPUS_PATH}. Run npm run scrape first.`);
  }
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const docs = corpus.docs || [];
  if (docs.length === 0) {
    throw new Error("Corpus has 0 documents.");
  }

  fs.rmSync(SEED_DIR, { recursive: true, force: true });
  fs.mkdirSync(SEED_DIR, { recursive: true });

  const files = [];

  // Part 0: clear existing rows cleanly (triggers keep FTS in sync)
  const resetFile = path.join(SEED_DIR, "000-reset.sql");
  fs.writeFileSync(
    resetFile,
    "DELETE FROM docs;\nDELETE FROM corpus_meta;\n",
    "utf8",
  );
  files.push(resetFile);

  // Batch docs in chunks of 100 rows (~200-400KB per SQL file, safe for D1 remote execute)
  const BATCH_SIZE = 100;
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    const chunk = docs.slice(i, i + BATCH_SIZE);
    const partNum = String(Math.floor(i / BATCH_SIZE) + 1).padStart(3, "0");
    const partFile = path.join(SEED_DIR, `${partNum}-docs.sql`);
    const lines = chunk.map(
      (d) =>
        `INSERT INTO docs (id, slug, doc_type, audience, category, subcategory, title, content_md, snippet, url, last_modified, scraped_at, word_count, links_json) VALUES (${[
          sqlStr(d.id),
          sqlStr(d.slug),
          sqlStr(d.doc_type),
          sqlStr(d.audience),
          sqlStr(d.category),
          sqlStr(d.subcategory),
          sqlStr(d.title),
          sqlStr(d.content_md),
          sqlStr(d.snippet),
          sqlStr(d.url),
          sqlStr(d.last_modified),
          sqlStr(d.scraped_at),
          Number(d.word_count || 0),
          sqlStr(JSON.stringify(d.links || [])),
        ].join(", ")});`,
    );
    fs.writeFileSync(partFile, lines.join("\n") + "\n", "utf8");
    files.push(partFile);
  }

  // Final part: corpus_meta + FTS optimize
  const metaFile = path.join(SEED_DIR, "999-meta.sql");
  const metaLines = [
    `INSERT INTO corpus_meta (key, value) VALUES ('last_synced', ${sqlStr(corpus.scrapedAt)});`,
    `INSERT INTO corpus_meta (key, value) VALUES ('total_docs', ${sqlStr(String(docs.length))});`,
    `INSERT INTO corpus_meta (key, value) VALUES ('counts_json', ${sqlStr(JSON.stringify(corpus.counts))});`,
    `INSERT INTO docs_fts(docs_fts) VALUES('optimize');`,
  ];
  fs.writeFileSync(metaFile, metaLines.join("\n") + "\n", "utf8");
  files.push(metaFile);

  console.log(`Generated ${files.length} SQL seed files for ${docs.length} documents in ${SEED_DIR}`);
  return files;
}

function executeSeed(files, mode) {
  const wranglerJs = path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
  const flag = mode === "remote" ? "--remote" : "--local";
  console.log(`\nSeeding D1 (${mode}) with ${files.length} files...`);
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    execFileSync(
      process.execPath,
      [wranglerJs, "d1", "execute", "cpf-faq-db", flag, "--yes", "--file", f],
      { cwd: ROOT, stdio: "pipe" },
    );
    if ((i + 1) % 5 === 0 || i === files.length - 1) {
      console.log(`   executed ${i + 1}/${files.length} (${path.basename(f)})`);
    }
  }
  console.log(`D1 (${mode}) seed complete!`);
}

const args = new Set(process.argv.slice(2));
const files = buildSeedFiles();
if (args.has("--local")) executeSeed(files, "local");
if (args.has("--remote")) executeSeed(files, "remote");

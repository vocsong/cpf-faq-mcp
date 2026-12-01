import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const CORPUS_PATH = path.join(DATA_DIR, "corpus.json");
const VECTORS_DIR = path.join(DATA_DIR, "vectors");
const EMBED_CACHE_PATH = path.join(DATA_DIR, "embeddings-cache.jsonl");

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "cf7a9b6e40ab75475a8ce9d76c2f37ab";
const MODEL = "@cf/baai/bge-base-en-v1.5";

function getAuthToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  const candidates = [
    path.join(os.homedir(), "AppData", "Roaming", "xdg.config", ".wrangler", "config", "default.toml"),
    path.join(os.homedir(), ".config", ".wrangler", "config", "default.toml"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const content = fs.readFileSync(p, "utf8");
      const m = content.match(/oauth_token\s*=\s*"([^"]+)"/);
      if (m?.[1]) return m[1];
    }
  }
  throw new Error("Could not locate Cloudflare API/OAuth token. Run `wrangler login` or set CLOUDFLARE_API_TOKEN.");
}

function buildEmbeddingText(doc) {
  const breadcrumb = [doc.audience.toUpperCase(), doc.category, doc.subcategory].filter(Boolean).join(" > ");
  // Keep well within bge-base-en-v1.5 512-token context window (~1400 chars)
  const body = doc.content_md.replace(/\s+/g, " ").trim().slice(0, 1100);
  return `[${breadcrumb}] ${doc.title}\n${body}`;
}

async function embedBatch(token, texts) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${MODEL}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    });
    if (res.ok) {
      const json = await res.json();
      if (!json.success || !Array.isArray(json.result?.data)) {
        throw new Error(`Unexpected AI response: ${JSON.stringify(json).slice(0, 300)}`);
      }
      return json.result.data;
    }
    const errText = await res.text();
    if (attempt === 4) {
      throw new Error(`Workers AI HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 1000 * attempt * attempt));
  }
}

async function main() {
  if (!fs.existsSync(CORPUS_PATH)) {
    throw new Error(`Missing ${CORPUS_PATH}. Run npm run scrape first.`);
  }
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const docs = corpus.docs || [];
  const token = getAuthToken();

  // Load any previously computed embeddings (keyed by url or legacy id) so interrupted runs resume cleanly
  const cachedByKey = new Map();
  if (fs.existsSync(EMBED_CACHE_PATH)) {
    const lines = fs.readFileSync(EMBED_CACHE_PATH, "utf8").split("\n").filter(Boolean);
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (Array.isArray(obj.values)) {
          if (obj.url) cachedByKey.set(obj.url.toLowerCase(), obj.values);
          if (obj.id) cachedByKey.set(obj.id, obj.values);
        }
      } catch {
        // Ignore partial tail line
      }
    }
  }

  const getVec = (d) =>
    cachedByKey.get(d.url.toLowerCase()) ||
    cachedByKey.get(d.id) ||
    cachedByKey.get(`faq:${d.slug}`);

  const missing = docs.filter((d) => !getVec(d));
  console.log(`Embeddings: ${docs.length - missing.length} cached, ${missing.length} to compute via ${MODEL}...`);

  const BATCH_SIZE = 40;
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batch = missing.slice(i, i + BATCH_SIZE);
    const texts = batch.map(buildEmbeddingText);
    const vectors = await embedBatch(token, texts);
    let appendBuf = "";
    for (let j = 0; j < batch.length; j++) {
      const d = batch[j];
      const values = vectors[j];
      cachedByKey.set(d.url.toLowerCase(), values);
      cachedByKey.set(d.id, values);
      appendBuf += JSON.stringify({ id: d.id, url: d.url, values }) + "\n";
    }
    fs.appendFileSync(EMBED_CACHE_PATH, appendBuf, "utf8");
    const done = Math.min(i + BATCH_SIZE, missing.length);
    if (done % 200 === 0 || done === missing.length) {
      console.log(`   embedded ${done}/${missing.length}`);
    }
  }

  // Write NDJSON chunks (500 vectors per file for fast, reliable wrangler vectorize upsert)
  fs.rmSync(VECTORS_DIR, { recursive: true, force: true });
  fs.mkdirSync(VECTORS_DIR, { recursive: true });

  const ndjsonFiles = [];
  const FILE_BATCH = 500;
  for (let i = 0; i < docs.length; i += FILE_BATCH) {
    const slice = docs.slice(i, i + FILE_BATCH);
    const partNum = String(Math.floor(i / FILE_BATCH) + 1).padStart(3, "0");
    const filePath = path.join(VECTORS_DIR, `vectors-${partNum}.ndjson`);
    const lines = [];
    for (const d of slice) {
      const values = getVec(d);
      if (!values) continue;
      lines.push(
        JSON.stringify({
          id: d.id,
          values,
          metadata: {
            audience: d.audience,
            doc_type: d.doc_type,
            category: d.category,
          },
        }),
      );
    }
    fs.writeFileSync(filePath, lines.join("\n") + "\n", "utf8");
    ndjsonFiles.push(filePath);
  }

  console.log(`Wrote ${ndjsonFiles.length} Vectorize NDJSON files.`);

  if (process.argv.includes("--upsert")) {
    const wranglerJs = path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
    for (let i = 0; i < ndjsonFiles.length; i++) {
      const f = ndjsonFiles[i];
      console.log(`Upserting ${path.basename(f)} (${i + 1}/${ndjsonFiles.length})...`);
      execFileSync(
        process.execPath,
        [wranglerJs, "vectorize", "upsert", "cpf-faq-vectors", "--file", f],
        { cwd: ROOT, stdio: "inherit" },
      );
    }
    console.log("Vectorize upsert complete!");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

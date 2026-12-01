# CPF FAQ MCP (`https://cpf-faq.vocs.io/mcp`)

Unofficial prototype, public headless **Streamable HTTP** Model Context Protocol (MCP) server indexing official public Singapore CPF FAQs and scheme guides from `cpf.gov.sg`.

Built for connecting consumer and developer AI agents (OpenAI Dots / ChatGPT, Meta Muse, Claude, MCP Inspector) to accurate, live-cited CPF knowledge without PII or Singpass data.

## Endpoints

- **`POST https://cpf-faq.vocs.io/mcp`** — Stateless Streamable HTTP MCP endpoint (no auth required)
- **`GET https://cpf-faq.vocs.io/health`** — JSON health & corpus coverage stats

## Retrieval Pipeline

1. **CPF Acronym & Colloquial Query Expansion** (`OA`, `SA`, `MA`, `RA`, `BRS`, `FRS`, `ERS`, `BHS`, `CPF LIFE`, `MRSS`, `LBS`, `CPFIS`, `OW/AW`, `CAYE`, platform workers, SA closure, etc.)
2. **Parallel Hybrid Retrieval:** Cloudflare D1 SQLite FTS5 (title-weighted BM25) + Cloudflare Vectorize (`@cf/baai/bge-base-en-v1.5`)
3. **Reciprocal Rank Fusion (RRF)** merging top lexical and semantic candidates
4. **Cross-Encoder Reranking** via Workers AI (`@cf/baai/bge-reranker-base`)

## MCP Surface

- **Tools (6 read-only):** `search_cpf_faq`, `get_cpf_faq`, `browse_cpf_faq_topics`, `find_related_cpf_faqs`, `list_recently_updated_cpf_faqs`, `get_cpf_faq_corpus_info`
- **Resources (3):** `cpf-faq://catalog`, `cpf-faq://glossary`, `cpf-faq://faq/{slug}`
- **Prompts (3):** `answer_cpf_question`, `compare_cpf_schemes`, `cpf_life_event_checklist`

## Refreshing the Corpus

```bash
npm run scrape
node scripts/build-seed-sql.mjs --local --remote
node scripts/embed-and-upsert.mjs --upsert
npm run deploy
npm run smoke
```

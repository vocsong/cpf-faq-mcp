import { expandCpfQuery } from "./glossary";
import type {
  Audience,
  CorpusInfo,
  CpfDocFull,
  CpfDocRow,
  CpfDocSummary,
  DocLink,
  DocType,
  SearchHit,
  SearchResponse,
} from "./types";

export const UNOFFICIAL_NOTICE =
  "Unofficial prototype MCP indexing public cpf.gov.sg FAQs and official guides. Always cite the official cpf.gov.sg URL and verify time-sensitive rates or personal eligibility on cpf.gov.sg.";

function safeParseLinks(linksJson: string): DocLink[] {
  try {
    const parsed = JSON.parse(linksJson);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toSummary(row: CpfDocRow): CpfDocSummary {
  return {
    id: row.id,
    slug: row.slug,
    doc_type: row.doc_type,
    audience: row.audience,
    category: row.category,
    subcategory: row.subcategory,
    title: row.title,
    snippet: row.snippet,
    url: row.url,
    last_modified: row.last_modified,
    word_count: row.word_count,
  };
}

function toFull(row: CpfDocRow): CpfDocFull {
  return {
    ...toSummary(row),
    content_md: row.content_md,
    scraped_at: row.scraped_at,
    official_links: safeParseLinks(row.links_json),
  };
}

export async function getLastSynced(db: D1Database): Promise<string> {
  const row = await db
    .prepare("SELECT value FROM corpus_meta WHERE key = 'last_synced'")
    .first<{ value: string }>();
  return row?.value || "unknown";
}

export interface SearchOptions {
  query: string;
  audience?: Audience | "all";
  doc_type?: DocType | "all";
  category?: string;
  limit?: number;
  include_full_content?: boolean;
}

interface LexicalCandidate {
  id: string;
  rank: number;
  bm25: number;
}

interface SemanticCandidate {
  id: string;
  rank: number;
  score: number;
}

function buildFilterClauses(opts: {
  audience?: Audience | "all";
  doc_type?: DocType | "all";
  category?: string;
  alias?: string;
}): { sql: string; binds: unknown[] } {
  const prefix = opts.alias ? `${opts.alias}.` : "";
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (opts.audience && opts.audience !== "all") {
    clauses.push(`${prefix}audience = ?`);
    binds.push(opts.audience);
  }
  if (opts.doc_type && opts.doc_type !== "all") {
    clauses.push(`${prefix}doc_type = ?`);
    binds.push(opts.doc_type);
  }
  if (opts.category && opts.category.trim()) {
    clauses.push(`LOWER(${prefix}category) LIKE ?`);
    binds.push(`%${opts.category.trim().toLowerCase()}%`);
  }
  return {
    sql: clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "",
    binds,
  };
}

async function lexicalSearch(
  db: D1Database,
  ftsStrict: string,
  ftsRelaxed: string,
  opts: SearchOptions,
  topK = 30,
): Promise<LexicalCandidate[]> {
  const filters = buildFilterClauses({
    audience: opts.audience,
    doc_type: opts.doc_type,
    category: opts.category,
    alias: "d",
  });

  const runFts = async (matchExpr: string, limit: number) => {
    if (!matchExpr.trim()) return [];
    const sql = `
      SELECT d.id, bm25(docs_fts, 10.0, 3.0, 2.0, 1.0) AS rank_score
      FROM docs_fts
      JOIN docs d ON d.doc_num = docs_fts.rowid
      WHERE docs_fts MATCH ?${filters.sql}
      ORDER BY rank_score ASC
      LIMIT ?
    `;
    const res = await db
      .prepare(sql)
      .bind(matchExpr, ...filters.binds, limit)
      .all<{ id: string; rank_score: number }>();
    return res.results || [];
  };

  const merged = new Map<string, number>();

  try {
    const strictRows = await runFts(ftsStrict, topK);
    for (const r of strictRows) {
      merged.set(r.id, r.rank_score);
    }
  } catch {
    // Fall through to relaxed query
  }

  if (merged.size < topK && ftsRelaxed && ftsRelaxed !== ftsStrict) {
    try {
      const relaxedRows = await runFts(ftsRelaxed, topK);
      for (const r of relaxedRows) {
        if (!merged.has(r.id)) {
          // Slight penalty so strict matches stay ahead of partial OR matches
          merged.set(r.id, r.rank_score + 1.5);
        }
      }
    } catch {
      // Ignore FTS syntax errors
    }
  }

  return [...merged.entries()]
    .sort((a, b) => a[1] - b[1])
    .slice(0, topK)
    .map(([id, bm25], idx) => ({ id, rank: idx + 1, bm25 }));
}

async function embedQuery(env: Env, text: string): Promise<number[] | null> {
  if (!env.AI) return null;
  try {
    const res = (await env.AI.run(
      (env.EMBED_MODEL || "@cf/baai/bge-base-en-v1.5") as Parameters<Ai["run"]>[0],
      { text: [text] } as Parameters<Ai["run"]>[1],
    )) as { data?: number[][] };
    const vec = res?.data?.[0];
    return Array.isArray(vec) && vec.length > 0 ? vec : null;
  } catch {
    return null;
  }
}

async function semanticSearch(
  env: Env,
  semanticQuery: string,
  opts: SearchOptions,
  topK = 30,
): Promise<SemanticCandidate[]> {
  if (!env.VECTOR_INDEX || !env.AI) return [];
  const vector = await embedQuery(env, semanticQuery);
  if (!vector) return [];

  const filter: VectorizeVectorMetadataFilter = {};
  if (opts.audience && opts.audience !== "all") {
    filter.audience = opts.audience;
  }
  if (opts.doc_type && opts.doc_type !== "all") {
    filter.doc_type = opts.doc_type;
  }

  try {
    const queryOpts: VectorizeQueryOptions = {
      topK,
      returnMetadata: "none",
    };
    if (Object.keys(filter).length > 0) {
      queryOpts.filter = filter;
    }
    const res = await env.VECTOR_INDEX.query(vector, queryOpts);
    return (res.matches || []).map((m, idx) => ({
      id: m.id,
      rank: idx + 1,
      score: m.score,
    }));
  } catch {
    return [];
  }
}

async function fetchDocsByIds(db: D1Database, ids: string[]): Promise<Map<string, CpfDocRow>> {
  const map = new Map<string, CpfDocRow>();
  if (ids.length === 0) return map;
  const placeholders = ids.map(() => "?").join(", ");
  const res = await db
    .prepare(`SELECT * FROM docs WHERE id IN (${placeholders})`)
    .bind(...ids)
    .all<CpfDocRow>();
  for (const row of res.results || []) {
    map.set(row.id, row);
  }
  return map;
}

async function rerankCandidates(
  env: Env,
  query: string,
  candidates: Array<{ doc: CpfDocRow; rrf: number; via: Set<"keyword" | "semantic" | "reranker"> }>,
): Promise<Array<{ doc: CpfDocRow; finalScore: number; via: Set<"keyword" | "semantic" | "reranker"> }> | null> {
  if (!env.AI || candidates.length <= 1) return null;
  try {
    const contexts = candidates.map((c) => {
      const header = `[${c.doc.audience.toUpperCase()} | ${c.doc.category}${c.doc.subcategory ? " > " + c.doc.subcategory : ""}] ${c.doc.title}`;
      const excerpt = c.doc.content_md.slice(0, 650);
      return { text: `${header}\n${excerpt}` };
    });

    const out = (await env.AI.run(
      (env.RERANK_MODEL || "@cf/baai/bge-reranker-base") as Parameters<Ai["run"]>[0],
      { query, contexts, top_k: candidates.length } as Parameters<Ai["run"]>[1],
    )) as { response?: Array<{ id: number; score: number }> };

    const scores = out?.response;
    if (!Array.isArray(scores) || scores.length === 0) return null;

    const maxRrf = Math.max(...candidates.map((c) => c.rrf), 1e-6);
    const ranked = scores
      .filter((s) => typeof s.id === "number" && s.id >= 0 && s.id < candidates.length)
      .map((s) => {
        const item = candidates[s.id];
        item.via.add("reranker");
        const normRrf = item.rrf / maxRrf;
        // Blend cross-encoder relevance (75%) with hybrid RRF agreement (25%)
        const finalScore = Number((0.75 * s.score + 0.25 * normRrf).toFixed(4));
        return { doc: item.doc, finalScore, via: item.via };
      })
      .sort((a, b) => b.finalScore - a.finalScore);

    return ranked.length > 0 ? ranked : null;
  } catch {
    return null;
  }
}

export async function searchCpfDocs(env: Env, opts: SearchOptions): Promise<SearchResponse> {
  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 20);
  const expanded = expandCpfQuery(opts.query);
  const lastSyncedPromise = getLastSynced(env.DB);

  // Run lexical FTS5 + semantic Vectorize in parallel
  const [lexicalHits, semanticHits] = await Promise.all([
    lexicalSearch(env.DB, expanded.ftsStrict, expanded.ftsRelaxed, opts, 30),
    semanticSearch(env, expanded.semanticQuery, opts, 30),
  ]);

  const RRF_K = 40;
  const fused = new Map<
    string,
    { rrf: number; via: Set<"keyword" | "semantic" | "reranker"> }
  >();

  for (const hit of lexicalHits) {
    const entry = fused.get(hit.id) || { rrf: 0, via: new Set() };
    entry.rrf += 1.0 / (RRF_K + hit.rank);
    entry.via.add("keyword");
    fused.set(hit.id, entry);
  }

  for (const hit of semanticHits) {
    const entry = fused.get(hit.id) || { rrf: 0, via: new Set() };
    entry.rrf += 1.15 / (RRF_K + hit.rank);
    entry.via.add("semantic");
    fused.set(hit.id, entry);
  }

  // Take top 18 fused IDs for D1 hydration & reranking
  const topIds = [...fused.entries()]
    .sort((a, b) => b[1].rrf - a[1].rrf)
    .slice(0, 18)
    .map(([id]) => id);

  const docsMap = await fetchDocsByIds(env.DB, topIds);

  // Apply post-filter on category for semantic hits (Vectorize exact-match vs substring category filter)
  const catFilter = opts.category?.trim().toLowerCase();
  const candidates = topIds
    .map((id) => {
      const doc = docsMap.get(id);
      const meta = fused.get(id)!;
      return doc ? { doc, rrf: meta.rrf, via: meta.via } : null;
    })
    .filter((c): c is NonNullable<typeof c> => {
      if (!c) return false;
      if (catFilter && !c.doc.category.toLowerCase().includes(catFilter)) return false;
      return true;
    })
    .slice(0, 15);

  // Boost exact title phrase matches slightly before reranking
  const rawLower = expanded.raw.toLowerCase();
  for (const c of candidates) {
    if (c.doc.title.toLowerCase().includes(rawLower)) {
      c.rrf *= 1.2;
    }
  }
  candidates.sort((a, b) => b.rrf - a.rrf);

  let retrievalMode: SearchResponse["retrieval_mode"] =
    semanticHits.length > 0 ? "hybrid_rrf" : "lexical_only";

  let finalRanked: Array<{
    doc: CpfDocRow;
    finalScore: number;
    via: Set<"keyword" | "semantic" | "reranker">;
  }>;

  const reranked = await rerankCandidates(env, expanded.semanticQuery, candidates);
  if (reranked) {
    retrievalMode = "hybrid_reranked";
    finalRanked = reranked;
  } else {
    const maxRrf = Math.max(...candidates.map((c) => c.rrf), 1e-6);
    finalRanked = candidates.map((c) => ({
      doc: c.doc,
      finalScore: Number((c.rrf / maxRrf).toFixed(4)),
      via: c.via,
    }));
  }

  const results: SearchHit[] = finalRanked.slice(0, limit).map(({ doc, finalScore, via }) => {
    const hit: SearchHit = {
      ...toSummary(doc),
      score: finalScore,
      matched_via: [...via],
    };
    if (opts.include_full_content) {
      hit.content_md = doc.content_md;
    }
    return hit;
  });

  return {
    query: expanded.raw,
    expanded_terms: expanded.expandedTerms,
    retrieval_mode: retrievalMode,
    total_returned: results.length,
    last_synced: await lastSyncedPromise,
    notice: UNOFFICIAL_NOTICE,
    results,
  };
}

export async function getDocsByIdentifiers(
  db: D1Database,
  identifiers: string[],
): Promise<{ docs: CpfDocFull[]; not_found: string[]; last_synced: string }> {
  const cleaned = identifiers.map((s) => s.trim()).filter(Boolean).slice(0, 5);
  const found: CpfDocFull[] = [];
  const notFound: string[] = [];

  for (const ident of cleaned) {
    // Allow matching by id, slug, full URL, or URL tail slug
    const tailSlug = ident.includes("/")
      ? ident.replace(/\/+$/, "").split("/").pop() || ident
      : ident;
    const row = await db
      .prepare(
        `SELECT * FROM docs
         WHERE id = ? OR slug = ? OR url = ? OR slug = ?
         LIMIT 1`,
      )
      .bind(ident, ident, ident, tailSlug)
      .first<CpfDocRow>();

    if (row) {
      found.push(toFull(row));
    } else {
      notFound.push(ident);
    }
  }

  return {
    docs: found,
    not_found: notFound,
    last_synced: await getLastSynced(db),
  };
}

export async function findRelatedDocs(
  env: Env,
  identifier: string,
  limit = 6,
): Promise<{
  source_doc: CpfDocSummary | null;
  related: Array<CpfDocSummary & { relation: "semantic" | "same_subcategory" | "same_category"; score?: number }>;
  last_synced: string;
}> {
  const maxLimit = Math.min(Math.max(limit, 1), 15);
  const { docs, last_synced } = await getDocsByIdentifiers(env.DB, [identifier]);
  const source = docs[0];
  if (!source) {
    return { source_doc: null, related: [], last_synced };
  }

  const relatedMap = new Map<
    string,
    { relation: "semantic" | "same_subcategory" | "same_category"; score?: number }
  >();

  // 1. Semantic nearest neighbors via Vectorize (using the document's stored vector)
  if (env.VECTOR_INDEX) {
    try {
      const vecs = await env.VECTOR_INDEX.getByIds([source.id]);
      const sourceVec = vecs?.[0]?.values;
      if (sourceVec && sourceVec.length > 0) {
        const matches = await env.VECTOR_INDEX.query(sourceVec, {
          topK: maxLimit + 4,
          returnMetadata: "none",
        });
        for (const m of matches.matches || []) {
          if (m.id === source.id) continue;
          relatedMap.set(m.id, {
            relation: "semantic",
            score: Number(m.score.toFixed(4)),
          });
        }
      }
    } catch {
      // Fallback to subcategory/category lookup below
    }
  }

  // 2. Same subcategory siblings (great for catching adjacent policy caveats)
  if (source.subcategory && relatedMap.size < maxLimit) {
    const subRows = await env.DB.prepare(
      `SELECT id FROM docs
       WHERE subcategory = ? AND id != ?
       LIMIT ?`,
    )
      .bind(source.subcategory, source.id, maxLimit)
      .all<{ id: string }>();
    for (const r of subRows.results || []) {
      if (!relatedMap.has(r.id)) {
        relatedMap.set(r.id, { relation: "same_subcategory" });
      }
    }
  }

  // 3. Same category fallback
  if (relatedMap.size < maxLimit) {
    const catRows = await env.DB.prepare(
      `SELECT id FROM docs
       WHERE audience = ? AND category = ? AND id != ?
       LIMIT ?`,
    )
      .bind(source.audience, source.category, source.id, maxLimit)
      .all<{ id: string }>();
    for (const r of catRows.results || []) {
      if (!relatedMap.has(r.id)) {
        relatedMap.set(r.id, { relation: "same_category" });
      }
    }
  }

  const ids = [...relatedMap.keys()].slice(0, maxLimit);
  const rowsMap = await fetchDocsByIds(env.DB, ids);
  const related = ids
    .map((id) => {
      const row = rowsMap.get(id);
      const rel = relatedMap.get(id)!;
      if (!row) return null;
      return {
        ...toSummary(row),
        relation: rel.relation,
        ...(rel.score !== undefined ? { score: rel.score } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return {
    source_doc: {
      id: source.id,
      slug: source.slug,
      doc_type: source.doc_type,
      audience: source.audience,
      category: source.category,
      subcategory: source.subcategory,
      title: source.title,
      snippet: source.snippet,
      url: source.url,
      last_modified: source.last_modified,
      word_count: source.word_count,
    },
    related,
    last_synced,
  };
}

export async function browseTopics(
  db: D1Database,
  opts: {
    audience?: Audience | "all";
    category?: string;
    subcategory?: string;
    limit?: number;
  },
) {
  const last_synced = await getLastSynced(db);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);

  // Level 3: List actual documents inside a specific category (+ optional subcategory)
  if (opts.category && opts.category.trim()) {
    const filters = buildFilterClauses({
      audience: opts.audience,
      category: opts.category,
    });
    const subBinds: unknown[] = [];
    let subSql = "";
    if (opts.subcategory && opts.subcategory.trim()) {
      subSql = " AND LOWER(subcategory) LIKE ?";
      subBinds.push(`%${opts.subcategory.trim().toLowerCase()}%`);
    }

    const [subRes, docsRes] = await Promise.all([
      db
        .prepare(
          `SELECT subcategory, COUNT(*) AS count
           FROM docs
           WHERE 1=1${filters.sql}${subSql}
           GROUP BY subcategory
           ORDER BY count DESC`,
        )
        .bind(...filters.binds, ...subBinds)
        .all<{ subcategory: string; count: number }>(),
      db
        .prepare(
          `SELECT * FROM docs
           WHERE 1=1${filters.sql}${subSql}
           ORDER BY CASE doc_type WHEN 'guide' THEN 0 WHEN 'policy_faq' THEN 1 ELSE 2 END, title ASC
           LIMIT ?`,
        )
        .bind(...filters.binds, ...subBinds, limit)
        .all<CpfDocRow>(),
    ]);

    return {
      mode: "category_detail",
      filter: {
        audience: opts.audience || "all",
        category: opts.category,
        subcategory: opts.subcategory || null,
      },
      last_synced,
      subcategories: (subRes.results || []).map((r) => ({
        subcategory: r.subcategory || "(Top-level / General)",
        count: r.count,
      })),
      documents: (docsRes.results || []).map(toSummary),
    };
  }

  // Top-level overview of all categories with document counts
  const filters = buildFilterClauses({ audience: opts.audience });
  const res = await db
    .prepare(
      `SELECT audience, category, doc_type, COUNT(*) AS count
       FROM docs
       WHERE 1=1${filters.sql}
       GROUP BY audience, category, doc_type
       ORDER BY audience ASC, count DESC`,
    )
    .bind(...filters.binds)
    .all<{ audience: string; category: string; doc_type: string; count: number }>();

  const grouped = new Map<
    string,
    { audience: string; category: string; total: number; by_type: Record<string, number> }
  >();
  for (const r of res.results || []) {
    const key = `${r.audience}::${r.category}`;
    const entry = grouped.get(key) || {
      audience: r.audience,
      category: r.category,
      total: 0,
      by_type: {},
    };
    entry.total += r.count;
    entry.by_type[r.doc_type] = r.count;
    grouped.set(key, entry);
  }

  return {
    mode: "taxonomy_overview",
    filter: { audience: opts.audience || "all" },
    last_synced,
    categories: [...grouped.values()].sort((a, b) => b.total - a.total),
  };
}

export async function listRecentlyUpdated(
  db: D1Database,
  opts: {
    audience?: Audience | "all";
    category?: string;
    doc_type?: DocType | "all";
    limit?: number;
  },
) {
  const limit = Math.min(Math.max(opts.limit ?? 15, 1), 50);
  const filters = buildFilterClauses({
    audience: opts.audience,
    category: opts.category,
    doc_type: opts.doc_type,
  });

  const [rowsRes, last_synced] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM docs
         WHERE last_modified != ''${filters.sql}
         ORDER BY last_modified DESC, title ASC
         LIMIT ?`,
      )
      .bind(...filters.binds, limit)
      .all<CpfDocRow>(),
    getLastSynced(db),
  ]);

  return {
    last_synced,
    total_returned: (rowsRes.results || []).length,
    documents: (rowsRes.results || []).map(toSummary),
  };
}

export async function getCorpusInfo(db: D1Database): Promise<CorpusInfo> {
  const [metaRes, typeRes, audRes, catRes] = await Promise.all([
    db.prepare("SELECT key, value FROM corpus_meta").all<{ key: string; value: string }>(),
    db.prepare("SELECT doc_type, COUNT(*) AS count FROM docs GROUP BY doc_type").all<{ doc_type: string; count: number }>(),
    db.prepare("SELECT audience, COUNT(*) AS count FROM docs GROUP BY audience").all<{ audience: string; count: number }>(),
    db
      .prepare(
        `SELECT audience, category, COUNT(*) AS count
         FROM docs
         GROUP BY audience, category
         ORDER BY count DESC`,
      )
      .all<{ audience: string; category: string; count: number }>(),
  ]);

  const meta = new Map((metaRes.results || []).map((r) => [r.key, r.value]));
  const counts_by_type: Record<string, number> = {};
  let total = 0;
  for (const r of typeRes.results || []) {
    counts_by_type[r.doc_type] = r.count;
    total += r.count;
  }

  const counts_by_audience: Record<string, number> = {};
  for (const r of audRes.results || []) {
    counts_by_audience[r.audience] = r.count;
  }

  return {
    service: "cpf-faq-mcp",
    status: "ok",
    unofficial_notice: UNOFFICIAL_NOTICE,
    source: "https://www.cpf.gov.sg (Service FAQs, Policy FAQs, CPF Clarifies & Official Scheme Guides)",
    last_synced: meta.get("last_synced") || "unknown",
    total_documents: total,
    counts_by_type,
    counts_by_audience,
    categories: catRes.results || [],
  };
}

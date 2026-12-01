import { describe, expect, it } from "vitest";
import { expandCpfQuery, renderGlossaryMarkdown } from "../src/glossary";
import worker from "../src/index";
import type { CpfDocRow } from "../src/types";

const SAMPLE_DOCS: CpfDocRow[] = [
  {
    doc_num: 1,
    id: "faq:sa-closure-age-55",
    slug: "sa-closure-age-55",
    doc_type: "faq",
    audience: "member",
    category: "Retirement Income",
    subcategory: "Special Account Closure",
    title: "What happens to my Special Account savings when I turn 55?",
    content_md:
      "When you turn 55, your Special Account (SA) is closed. Your SA savings are transferred to your Retirement Account (RA) up to your Full Retirement Sum (FRS), and any remaining balance goes to your Ordinary Account (OA).",
    snippet:
      "When you turn 55, your Special Account (SA) is closed. Your SA savings are transferred to your Retirement Account (RA) up to your FRS.",
    url: "https://www.cpf.gov.sg/service/article/sa-closure-age-55",
    last_modified: "2026-11-15",
    scraped_at: "2026-12-01T15:00:00.000Z",
    word_count: 38,
    links_json: JSON.stringify([
      { url: "https://www.cpf.gov.sg/member/retirement-income", text: "Retirement Income" },
    ]),
  },
  {
    doc_num: 2,
    id: "faq:medisave-parents-outpatient",
    slug: "medisave-parents-outpatient",
    doc_type: "faq",
    audience: "member",
    category: "Healthcare Financing",
    subcategory: "MediSave > Outpatient Scans",
    title: "Can I use my MediSave for my parents' outpatient MRI or CT scans?",
    content_md:
      "Yes, you can use your MediSave up to $300 per year per patient for outpatient diagnostic scans such as MRI and CT scans for yourself or approved family members including your parents.",
    snippet:
      "Yes, you can use your MediSave up to $300 per year per patient for outpatient diagnostic scans for yourself or parents.",
    url: "https://www.cpf.gov.sg/service/article/medisave-parents-outpatient",
    last_modified: "2026-11-28",
    scraped_at: "2026-12-01T15:00:00.000Z",
    word_count: 34,
    links_json: "[]",
  },
  {
    doc_num: 3,
    id: "guide:employer--platform-operators--rates",
    slug: "guide--employer--platform-operators--rates",
    doc_type: "guide",
    audience: "employer",
    category: "Platform Operator",
    subcategory: "Contribution Rates",
    title: "CPF contribution rates for platform workers and platform operators",
    content_md:
      "Platform operators must deduct and submit CPF contributions for eligible platform workers born on or after 1 January 1995 or who opt in.",
    snippet:
      "Platform operators must deduct and submit CPF contributions for eligible platform workers.",
    url: "https://www.cpf.gov.sg/employer/platform-operators/rates",
    last_modified: "2026-11-20",
    scraped_at: "2026-12-01T15:00:00.000Z",
    word_count: 22,
    links_json: "[]",
  },
];

function createMockEnv(): Env {
  const mockDb = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T>() {
          if (sql.includes("FROM corpus_meta")) {
            return { value: "2026-12-01T15:00:00.000Z" } as T;
          }
          if (sql.includes("WHERE id = ? OR slug = ?")) {
            const [ident, , , tail] = bound as string[];
            const hit = SAMPLE_DOCS.find(
              (d) =>
                d.id === ident || d.slug === ident || d.url === ident || d.slug === tail,
            );
            return (hit ?? null) as T;
          }
          return null as T;
        },
        async all<T>() {
          if (sql.includes("FROM docs_fts")) {
            const matchExpr = String(bound[0] || "").toLowerCase();
            const terms = matchExpr
              .replace(/"/g, "")
              .split(/\s+(?:and|or)\s+/i)
              .map((t) => t.trim())
              .filter(Boolean);
            const scored = SAMPLE_DOCS.map((d) => {
              const hay = `${d.title} ${d.category} ${d.subcategory} ${d.content_md}`.toLowerCase();
              const hits = terms.filter((t) => hay.includes(t)).length;
              return { id: d.id, rank_score: hits > 0 ? -hits : 0, hits };
            })
              .filter((x) => x.hits > 0)
              .sort((a, b) => a.rank_score - b.rank_score);
            return { results: scored as unknown as T[] };
          }
          if (sql.includes("WHERE id IN")) {
            const ids = new Set(bound as string[]);
            return { results: SAMPLE_DOCS.filter((d) => ids.has(d.id)) as unknown as T[] };
          }
          if (sql.includes("FROM corpus_meta")) {
            return {
              results: [
                { key: "last_synced", value: "2026-12-01T15:00:00.000Z" },
              ] as unknown as T[],
            };
          }
          if (sql.includes("GROUP BY doc_type")) {
            return {
              results: [
                { doc_type: "faq", count: 2 },
                { doc_type: "guide", count: 1 },
              ] as unknown as T[],
            };
          }
          if (sql.includes("GROUP BY audience, category, doc_type")) {
            return {
              results: SAMPLE_DOCS.map((d) => ({
                audience: d.audience,
                category: d.category,
                doc_type: d.doc_type,
                count: 1,
              })) as unknown as T[],
            };
          }
          if (sql.includes("GROUP BY audience, category")) {
            return {
              results: SAMPLE_DOCS.map((d) => ({
                audience: d.audience,
                category: d.category,
                count: 1,
              })) as unknown as T[],
            };
          }
          if (sql.includes("GROUP BY audience")) {
            return {
              results: [
                { audience: "member", count: 2 },
                { audience: "employer", count: 1 },
              ] as unknown as T[],
            };
          }
          if (sql.includes("ORDER BY last_modified DESC")) {
            const sorted = [...SAMPLE_DOCS].sort((a, b) =>
              b.last_modified.localeCompare(a.last_modified),
            );
            return { results: sorted as unknown as T[] };
          }
          return { results: SAMPLE_DOCS as unknown as T[] };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  const mockVectorIndex = {
    async query() {
      return {
        count: 2,
        matches: [
          { id: "faq:sa-closure-age-55", score: 0.91 },
          { id: "faq:medisave-parents-outpatient", score: 0.52 },
        ],
      };
    },
    async getByIds(ids: string[]) {
      return ids.map((id) => ({ id, values: [0.1, 0.2, 0.3] }));
    },
  } as unknown as VectorizeIndex;

  const mockAi = {
    async run(model: string, input: Record<string, unknown>) {
      if (model.includes("reranker")) {
        const contexts = (input.contexts as Array<{ text: string }>) || [];
        return {
          response: contexts.map((_, idx) => ({ id: idx, score: 0.95 - idx * 0.1 })),
        };
      }
      return { data: [[0.1, 0.2, 0.3]] };
    },
  } as unknown as Ai;

  return {
    DB: mockDb,
    VECTOR_INDEX: mockVectorIndex,
    AI: mockAi,
    PUBLIC_ORIGIN: "https://cpf-faq.vocs.io",
    EMBED_MODEL: "@cf/baai/bge-base-en-v1.5",
    RERANK_MODEL: "@cf/baai/bge-reranker-base",
  };
}

async function callMcp(env: Env, method: string, params: Record<string, unknown> = {}, id = 1) {
  const req = new Request("https://cpf-faq.vocs.io/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const res = await worker.fetch(req, env);
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
}

describe("CPF Glossary & Query Expansion", () => {
  it("expands CPF acronyms and colloquial Singapore phrasing", () => {
    const exp = expandCpfQuery("SA closed at 55 FRS withdrawal");
    expect(exp.expandedTerms).toContain("Special Account");
    expect(exp.expandedTerms).toContain("Full Retirement Sum");
    expect(exp.ftsStrict).toContain('"frs"');
  });

  it("renders a markdown glossary table", () => {
    const md = renderGlossaryMarkdown();
    expect(md).toContain("| **CPF LIFE** |");
    expect(md).toContain("| **BHS** |");
  });
});

describe("Headless Streamable HTTP MCP Server", () => {
  const env = createMockEnv();

  it("serves /health and returns 404 JSON for root (pure headless)", async () => {
    const health = await worker.fetch(new Request("https://cpf-faq.vocs.io/health"), env);
    expect(health.status).toBe(200);
    const data = (await health.json()) as Record<string, unknown>;
    expect(data.service).toBe("cpf-faq-mcp");
    expect(data.total_documents).toBe(3);

    const root = await worker.fetch(new Request("https://cpf-faq.vocs.io/"), env);
    expect(root.status).toBe(404);

    const getMcp = await worker.fetch(new Request("https://cpf-faq.vocs.io/mcp"), env);
    expect(getMcp.status).toBe(405);
  });

  it("lists all 6 tools, 2 static resources, and 3 prompts over MCP JSON-RPC", async () => {
    const init = await callMcp(env, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test-client", version: "0.1.0" },
    });
    expect(init.status).toBe(200);

    const tools = await callMcp(env, "tools/list", {}, 2);
    const toolNames = ((tools.body.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    expect(toolNames).toEqual([
      "search_cpf_faq",
      "get_cpf_faq",
      "browse_cpf_faq_topics",
      "find_related_cpf_faqs",
      "list_recently_updated_cpf_faqs",
      "get_cpf_faq_corpus_info",
    ]);

    const prompts = await callMcp(env, "prompts/list", {}, 3);
    const promptNames = ((prompts.body.result as { prompts: Array<{ name: string }> }).prompts).map((p) => p.name);
    expect(promptNames).toEqual([
      "answer_cpf_question",
      "compare_cpf_schemes",
      "cpf_life_event_checklist",
    ]);
  });

  it("executes hybrid reranked search_cpf_faq and get_cpf_faq cleanly", async () => {
    const search = await callMcp(
      env,
      "tools/call",
      { name: "search_cpf_faq", arguments: { query: "SA closed at 55", limit: 3 } },
      4,
    );
    expect(search.status).toBe(200);
    const content = (search.body.result as { content: Array<{ text: string }> }).content[0].text;
    const parsed = JSON.parse(content);
    expect(parsed.retrieval_mode).toBe("hybrid_reranked");
    expect(parsed.results[0].slug).toBe("sa-closure-age-55");

    const full = await callMcp(
      env,
      "tools/call",
      { name: "get_cpf_faq", arguments: { identifiers: ["sa-closure-age-55"] } },
      5,
    );
    const fullParsed = JSON.parse(
      (full.body.result as { content: Array<{ text: string }> }).content[0].text,
    );
    expect(fullParsed.docs).toHaveLength(1);
    expect(fullParsed.docs[0].url).toBe("https://www.cpf.gov.sg/service/article/sa-closure-age-55");
  });

  it("reads the cpf-faq://glossary and cpf-faq://faq/{slug} resources", async () => {
    const glossary = await callMcp(env, "resources/read", { uri: "cpf-faq://glossary" }, 6);
    const gText = (glossary.body.result as { contents: Array<{ text: string }> }).contents[0].text;
    expect(gText).toContain("Basic Healthcare Sum");

    const docRes = await callMcp(
      env,
      "resources/read",
      { uri: "cpf-faq://faq/medisave-parents-outpatient" },
      7,
    );
    const dText = (docRes.body.result as { contents: Array<{ text: string }> }).contents[0].text;
    expect(dText).toContain("MRI and CT scans");
  });
});

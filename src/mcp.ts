import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { renderGlossaryMarkdown } from "./glossary";
import {
  browseTopics,
  findRelatedDocs,
  getCorpusInfo,
  getDocsByIdentifiers,
  listRecentlyUpdated,
  searchCpfDocs,
  UNOFFICIAL_NOTICE,
} from "./search";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function createCpfFaqMcpServer(env: Env): McpServer {
  const server = new McpServer({
    name: "cpf-faq-mcp",
    version: "0.1.0",
  });

  // ---------------------------------------------------------------------------
  // 1. TOOLS (6 focused, composable read-only tools)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "search_cpf_faq",
    {
      title: "Search Singapore CPF FAQs & Official Guides",
      description:
        "Hybrid semantic + keyword + cross-encoder reranked search across official Singapore CPF FAQs (Member & Employer), CPF Clarifies Policy FAQs, and official scheme guides from cpf.gov.sg. Understands CPF acronyms (OA, SA, MA, RA, BRS, FRS, ERS, BHS, CPF LIFE, MRSS, LBS, CPFIS, OW/AW, CAYE, etc.) and colloquial phrasing. For detailed policy rules, follow up with get_cpf_faq on the top matching slug(s) and always cite the exact cpf.gov.sg URL returned.",
      inputSchema: {
        query: z
          .string()
          .min(2)
          .max(400)
          .describe("Natural-language question or keywords about Singapore CPF."),
        audience: z
          .enum(["all", "member", "employer"])
          .optional()
          .default("all")
          .describe("Filter by audience: 'member', 'employer', or 'all' (default)."),
        doc_type: z
          .enum(["all", "faq", "policy_faq", "clarification", "guide"])
          .optional()
          .default("all")
          .describe("Filter by document type (default 'all')."),
        category: z
          .string()
          .max(100)
          .optional()
          .describe(
            "Optional category substring filter, e.g. 'Retirement Income', 'Healthcare Financing', 'Home Ownership', 'Platform Operator'.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .default(8)
          .describe("Maximum results to return (1–20, default 8)."),
        include_full_content: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "If true, include full verbatim Markdown answers inline (best with limit <= 5). Default false returns concise snippets.",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const result = await searchCpfDocs(env, {
        query: args.query,
        audience: args.audience,
        doc_type: args.doc_type,
        category: args.category,
        limit: args.limit,
        include_full_content: args.include_full_content,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "get_cpf_faq",
    {
      title: "Get Full Official CPF FAQ or Guide",
      description:
        "Retrieve the full verbatim Markdown answer (including tables, eligibility conditions, caveats, and official cpf.gov.sg links) for one or up to 5 CPF FAQs/guides in a single call. Accepts slug(s), document ID(s), or full cpf.gov.sg URL(s) returned by search_cpf_faq or browse_cpf_faq_topics.",
      inputSchema: {
        identifiers: z
          .array(z.string().min(1).max(300))
          .min(1)
          .max(5)
          .describe("One to five FAQ slugs, document IDs, or full cpf.gov.sg URLs."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const result = await getDocsByIdentifiers(env.DB, args.identifiers);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ...result,
                notice: UNOFFICIAL_NOTICE,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "browse_cpf_faq_topics",
    {
      title: "Browse CPF FAQ Categories & Subcategories",
      description:
        "Explore the official Singapore CPF knowledge taxonomy. Call with no category to list all Member & Employer categories with exact document counts; pass a category (and optional subcategory) to list subcategories and matching FAQ/guide titles.",
      inputSchema: {
        audience: z
          .enum(["all", "member", "employer"])
          .optional()
          .default("all")
          .describe("Filter taxonomy by audience."),
        category: z
          .string()
          .max(100)
          .optional()
          .describe("Optional category name (or substring) to drill into."),
        subcategory: z
          .string()
          .max(150)
          .optional()
          .describe("Optional subcategory filter when category is specified."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .default(30)
          .describe("Maximum documents to list when drilling into a category (default 30)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const result = await browseTopics(env.DB, {
        audience: args.audience,
        category: args.category,
        subcategory: args.subcategory,
        limit: args.limit,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "find_related_cpf_faqs",
    {
      title: "Find Related CPF FAQs & Policy Caveats",
      description:
        "Given a CPF FAQ slug, ID, or URL, finds the most closely related official FAQs and guides via semantic nearest neighbors and same-subcategory siblings. Ideal for catching edge cases, exceptions, or adjacent rules the user did not explicitly ask about.",
      inputSchema: {
        identifier: z
          .string()
          .min(1)
          .max(300)
          .describe("Source FAQ slug, document ID, or official cpf.gov.sg URL."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(15)
          .optional()
          .default(6)
          .describe("Maximum related documents to return (default 6)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const result = await findRelatedDocs(env, args.identifier, args.limit);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "list_recently_updated_cpf_faqs",
    {
      title: "List Recently Updated CPF FAQs & Guides",
      description:
        "Returns the most recently modified official CPF FAQs and policy guides based on cpf.gov.sg sitemap last-modified dates, optionally filtered by audience, category, or document type.",
      inputSchema: {
        audience: z.enum(["all", "member", "employer"]).optional().default("all"),
        category: z.string().max(100).optional(),
        doc_type: z
          .enum(["all", "faq", "policy_faq", "clarification", "guide"])
          .optional()
          .default("all"),
        limit: z.number().int().min(1).max(50).optional().default(15),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const result = await listRecentlyUpdated(env.DB, {
        audience: args.audience,
        category: args.category,
        doc_type: args.doc_type,
        limit: args.limit,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "get_cpf_faq_corpus_info",
    {
      title: "Get CPF Knowledge Corpus Coverage & Sync Status",
      description:
        "Returns live coverage metadata for this CPF MCP server: total documents indexed, breakdown by document type (Service FAQs, Policy FAQs, Clarifications, Official Guides), breakdown by Member/Employer category, last_synced timestamp, and source attribution.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      const info = await getCorpusInfo(env.DB);
      return {
        content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // 2. RESOURCES (Full MCP spec showcase)
  // ---------------------------------------------------------------------------

  server.registerResource(
    "cpf-faq-catalog",
    "cpf-faq://catalog",
    {
      title: "CPF FAQ & Official Knowledge Catalog",
      description: "Live JSON index of document counts, categories, and sync metadata.",
      mimeType: "application/json",
    },
    async (uri) => {
      const info = await getCorpusInfo(env.DB);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(info, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "cpf-glossary",
    "cpf-faq://glossary",
    {
      title: "Singapore CPF Acronyms & Scheme Glossary",
      description: "Reference glossary of official CPF abbreviations (OA, SA, MA, RA, BRS, FRS, ERS, BHS, CPF LIFE, MRSS, LBS, etc.).",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: renderGlossaryMarkdown(),
        },
      ],
    }),
  );

  server.registerResource(
    "cpf-faq-document",
    new ResourceTemplate("cpf-faq://faq/{slug}", { list: undefined }),
    {
      title: "Official CPF FAQ / Guide Document",
      description: "Canonical verbatim Markdown document for a specific CPF FAQ or guide by slug.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const rawSlug = Array.isArray(variables.slug) ? variables.slug[0] : variables.slug;
      const slug = decodeURIComponent(String(rawSlug || ""));
      const { docs } = await getDocsByIdentifiers(env.DB, [slug]);
      const doc = docs[0];
      if (!doc) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/markdown",
              text: `# Not Found\n\nNo CPF FAQ or guide matched slug \`${slug}\`.`,
            },
          ],
        };
      }

      const md = [
        `# ${doc.title}`,
        "",
        `- **Source:** ${doc.url}`,
        `- **Type:** ${doc.doc_type} | **Audience:** ${doc.audience}`,
        `- **Category:** ${doc.category}${doc.subcategory ? ` > ${doc.subcategory}` : ""}`,
        `- **Last modified:** ${doc.last_modified || "N/A"} | **Synced:** ${doc.scraped_at}`,
        "",
        "---",
        "",
        doc.content_md,
      ].join("\n");

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: md,
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // 3. PROMPTS (Guided executive-ready CPF workflows)
  // ---------------------------------------------------------------------------

  server.registerPrompt(
    "answer_cpf_question",
    {
      title: "Answer a CPF Question (Strictly Grounded)",
      description:
        "Guided workflow to answer a Singapore CPF question accurately using official FAQs, checking caveats/exceptions, and citing exact cpf.gov.sg URLs.",
      argsSchema: {
        question: z.string().min(3).describe("The user's question about Singapore CPF."),
        audience: z
          .enum(["member", "employer", "all"])
          .optional()
          .describe("Optional audience focus (member, employer, or all)."),
      },
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Answer the following Singapore CPF question strictly using the cpf-faq-mcp tools:`,
              `Question: "${args.question}"`,
              args.audience ? `Audience hint: ${args.audience}` : "",
              "",
              "Workflow:",
              "1. Call `search_cpf_faq` to locate the most relevant official CPF FAQs and guides.",
              "2. Call `get_cpf_faq` on the top 1–3 matching slugs to read the full verbatim text, tables, and conditions (never rely on snippets alone).",
              "3. If the question involves eligibility, age thresholds, or exceptions, call `find_related_cpf_faqs` on the primary FAQ to check for caveats.",
              "4. Answer clearly and concisely in plain English. Do NOT invent dollar thresholds, interest rates, or age rules not present in the retrieved text.",
              "5. Always include clickable official `cpf.gov.sg` source links and note the corpus `last_synced` date.",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "compare_cpf_schemes",
    {
      title: "Compare Two CPF Schemes or Options",
      description:
        "Builds a structured side-by-side comparison of two CPF schemes/options grounded strictly in official CPF FAQs and guides.",
      argsSchema: {
        option_a: z.string().min(2).describe("First CPF scheme/option (e.g. 'CPF LIFE Standard Plan')."),
        option_b: z.string().min(2).describe("Second CPF scheme/option (e.g. 'CPF LIFE Escalating Plan')."),
      },
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Compare **${args.option_a}** vs **${args.option_b}** using cpf-faq-mcp.`,
              "",
              "1. Search and fetch full official CPF FAQs/guides for both options via `search_cpf_faq` and `get_cpf_faq`.",
              "2. Present a clean Markdown comparison table covering: Eligibility, How it works, Payouts/Benefits, Key trade-offs/caveats.",
              "3. Cite the exact `cpf.gov.sg` URLs for every factual claim and note the `last_synced` date.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "cpf_life_event_checklist",
    {
      title: "CPF Life-Event Checklist",
      description:
        "Generates an official FAQ-backed action checklist for a major Singapore CPF milestone (e.g. turning 55, buying a BTO, becoming a platform worker, hiring an employee, estate nomination).",
      argsSchema: {
        scenario: z
          .string()
          .min(3)
          .describe(
            "Life event or scenario, e.g. 'turning 55 after SA closure', 'buying first BTO flat', 'starting as a platform worker', 'hiring my first employee in Singapore'.",
          ),
      },
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Create a practical, step-by-step CPF checklist for: **${args.scenario}**.`,
              "",
              "1. Use `search_cpf_faq` (and `browse_cpf_faq_topics` if helpful) to gather all relevant official FAQs and scheme guides.",
              "2. Fetch full verbatim details via `get_cpf_faq` for the most critical rules and deadlines.",
              "3. Organize the response into clear action steps, key numbers/deadlines from official text, common gotchas, and direct `cpf.gov.sg` links.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  return server;
}

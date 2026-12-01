export type DocType = "faq" | "policy_faq" | "clarification" | "guide";
export type Audience = "member" | "employer" | "general";

export interface DocLink {
  url: string;
  text: string;
}

export interface CpfDocRow {
  doc_num: number;
  id: string;
  slug: string;
  doc_type: DocType;
  audience: Audience;
  category: string;
  subcategory: string;
  title: string;
  content_md: string;
  snippet: string;
  url: string;
  last_modified: string;
  scraped_at: string;
  word_count: number;
  links_json: string;
}

export interface CpfDocSummary {
  id: string;
  slug: string;
  doc_type: DocType;
  audience: Audience;
  category: string;
  subcategory: string;
  title: string;
  snippet: string;
  url: string;
  last_modified: string;
  word_count: number;
}

export interface CpfDocFull extends CpfDocSummary {
  content_md: string;
  scraped_at: string;
  official_links: DocLink[];
}

export interface SearchHit extends CpfDocSummary {
  score: number;
  matched_via: ("keyword" | "semantic" | "reranker")[];
  content_md?: string;
}

export interface SearchResponse {
  query: string;
  expanded_terms: string[];
  retrieval_mode: "hybrid_reranked" | "hybrid_rrf" | "lexical_only";
  total_returned: number;
  last_synced: string;
  notice: string;
  results: SearchHit[];
}

export interface CorpusInfo {
  service: string;
  status: string;
  unofficial_notice: string;
  source: string;
  last_synced: string;
  total_documents: number;
  counts_by_type: Record<string, number>;
  counts_by_audience: Record<string, number>;
  categories: Array<{
    audience: string;
    category: string;
    count: number;
    description?: string;
  }>;
}

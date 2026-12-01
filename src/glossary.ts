export interface GlossaryEntry {
  term: string;
  expansion: string;
  description: string;
}

export const CPF_GLOSSARY: readonly GlossaryEntry[] = [
  { term: "OA", expansion: "Ordinary Account", description: "CPF account primarily for housing, insurance, investment, and education." },
  { term: "SA", expansion: "Special Account", description: "CPF account for old age and retirement-related investments (closed for members aged 55 and above from Jan 2025)." },
  { term: "MA", expansion: "MediSave Account", description: "CPF account for hospitalisation expenses and approved medical insurance." },
  { term: "RA", expansion: "Retirement Account", description: "CPF account created at age 55 to set aside the Retirement Sum for monthly payouts." },
  { term: "BRS", expansion: "Basic Retirement Sum", description: "Baseline Retirement Sum for members who own a property with sufficient remaining lease." },
  { term: "FRS", expansion: "Full Retirement Sum", description: "Standard Retirement Sum (2x BRS) for monthly retirement payouts without a property pledge." },
  { term: "ERS", expansion: "Enhanced Retirement Sum", description: "Maximum amount members aged 55+ can top up to RA for higher monthly payouts (4x BRS from 2025)." },
  { term: "BHS", expansion: "Basic Healthcare Sum", description: "Estimated savings needed in MediSave Account for basic subsidised healthcare needs in old age." },
  { term: "CPF LIFE", expansion: "CPF Lifelong Income For The Elderly", description: "National longevity insurance annuity scheme providing lifelong monthly payouts (Standard, Basic, Escalating plans)." },
  { term: "RSS", expansion: "Retirement Sum Scheme", description: "Legacy monthly payout scheme for members not on CPF LIFE." },
  { term: "RSTU", expansion: "Retirement Sum Topping-Up Scheme", description: "Scheme to top up own or loved ones' SA/RA with cash or CPF transfers, with possible tax relief." },
  { term: "MRSS", expansion: "Matched Retirement Savings Scheme", description: "Government dollar-for-dollar matching grant for cash top-ups to eligible senior members' Retirement Accounts." },
  { term: "LBS", expansion: "Lease Buyback Scheme", description: "HDB monetisation option where elderly flat owners sell part of their flat's tail lease to top up RA." },
  { term: "SHB", expansion: "Silver Housing Bonus", description: "Cash bonus for seniors right-sizing to a 3-room or smaller HDB flat and topping up their RA." },
  { term: "SSS", expansion: "Silver Support Scheme", description: "Quarterly cash supplement for seniors with low lifetime wages and little family support." },
  { term: "WIS", expansion: "Workfare Income Supplement", description: "Cash and CPF top-ups supplementing income and retirement savings of lower-wage Singaporean workers." },
  { term: "CPFIS", expansion: "CPF Investment Scheme", description: "Scheme allowing members to invest OA (CPFIS-OA) and SA (CPFIS-SA) savings in approved instruments." },
  { term: "HPS", expansion: "Home Protection Scheme", description: "Mortgage-reducing insurance protecting HDB flat owners and families from losing their flat." },
  { term: "DPS", expansion: "Dependants' Protection Scheme", description: "Opt-out term life insurance providing basic coverage upon death, terminal illness, or total permanent disability." },
  { term: "MSHL", expansion: "MediShield Life", description: "Universal basic health insurance plan protecting Singapore Citizens and PRs against large hospital bills." },
  { term: "ISP", expansion: "Integrated Shield Plan", description: "Private insurance plan comprising MediShield Life plus an additional private insurance component." },
  { term: "CSL", expansion: "CareShield Life", description: "Long-term care insurance providing monthly cash payouts in the event of severe disability." },
  { term: "EHG", expansion: "Enhanced CPF Housing Grant", description: "Income-tiered CPF housing grant for eligible first-timer HDB flat buyers." },
  { term: "PHG", expansion: "Proximity Housing Grant", description: "CPF housing grant for buying a resale HDB flat to live with or near parents/children." },
  { term: "PSEA", expansion: "Post-Secondary Education Account", description: "MOE account for post-secondary education; unused funds transfer to CPF OA around age 31." },
  { term: "OW", expansion: "Ordinary Wages", description: "Wages due or granted wholly and exclusively in respect of employment in that month (subject to OW ceiling)." },
  { term: "AW", expansion: "Additional Wages", description: "Wages not granted wholly and exclusively for the month, such as annual bonus or leave pay (subject to AW ceiling)." },
  { term: "VC", expansion: "Voluntary Contribution", description: "Voluntary cash top-ups to all three CPF accounts or MediSave Account, subject to CPF Annual Limit." },
  { term: "VC-MA", expansion: "Voluntary Contribution to MediSave Account", description: "Cash top-up specifically to MediSave Account up to BHS and CPF Annual Limit." },
  { term: "CAYE", expansion: "Contribute As You Earn", description: "Scheme where corporate service buyers deduct and contribute MediSave for self-employed persons as payments are made." },
  { term: "SEP", expansion: "Self-Employed Person", description: "Singapore Citizen or PR who earns income from trade, business, profession, or vocation (mandatory MediSave)." },
  { term: "PR", expansion: "Permanent Resident", description: "Singapore Permanent Resident; first two years have graduated CPF contribution rates." },
  { term: "BTO", expansion: "Build-To-Order", description: "HDB new flat launch; CPF OA savings and grants can be used for downpayment and mortgage." },
  { term: "LPA", expansion: "Lasting Power of Attorney", description: "Legal document appointing donees; note CPF nomination is separate from a will and LPA." },
  { term: "NRIC", expansion: "National Registration Identity Card", description: "Singapore national identity number used as CPF account reference." },
  { term: "Singpass", expansion: "Singapore Personal Access", description: "Digital identity used to log in to CPF digital services." },
];

const ACRONYM_MAP = new Map<string, string>(
  CPF_GLOSSARY.map((e) => [e.term.toLowerCase(), e.expansion]),
);

// Common Singapore conversational synonyms mapped to official CPF phrasing
const COLLOQUIAL_EXPANSIONS: Array<[RegExp, string]> = [
  [/\b(?:take out|withdraw all|cash out)\b/i, "withdrawal age 55"],
  [/\b(?:sa clos(?:ed|ure|ing)|special account clos(?:ed|ure|ing))\b/i, "Special Account closure Retirement Account 55"],
  [/\b(?:mum|mom|dad|mother|father|parents?)\b/i, "family members parents dependants"],
  [/\b(?:grab|foodpanda|deliveroo|gojek|delivery rider|private hire|phv)\b/i, "platform worker platform operator"],
  [/\b(?:interest|4%|2\.5%|extra interest)\b/i, "CPF interest rates"],
  [/\b(?:die|dies|died|pass away|passed away|death|will)\b/i, "nomination passing away deceased"],
  [/\b(?:tax relief|tax deduction)\b/i, "Retirement Sum Topping-Up tax relief"],
  [/\b(?:downsize|right-size|rightsize|sell lease)\b/i, "Lease Buyback Scheme Silver Housing Bonus"],
];

export interface ExpandedQuery {
  raw: string;
  semanticQuery: string;
  expandedTerms: string[];
  ftsStrict: string;
  ftsRelaxed: string;
}

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for",
  "from", "get", "have", "how", "i", "if", "in", "is", "it", "me", "my", "of",
  "on", "or", "should", "that", "the", "their", "them", "they", "this", "to",
  "us", "was", "we", "what", "when", "where", "which", "who", "why", "will",
  "with", "would", "you", "your",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter((t) => t.length >= 2);
}

export function expandCpfQuery(rawInput: string): ExpandedQuery {
  const raw = rawInput.trim().replace(/\s+/g, " ");
  const expandedTerms: string[] = [];

  // Match known CPF acronyms as standalone tokens (case-insensitive)
  const rawTokens = tokenize(raw);
  for (const tok of rawTokens) {
    const exp = ACRONYM_MAP.get(tok);
    if (exp && !raw.toLowerCase().includes(exp.toLowerCase())) {
      expandedTerms.push(exp);
    }
  }

  // Also check hyphenated acronyms like VC-MA
  for (const [key, exp] of ACRONYM_MAP.entries()) {
    if (key.includes("-") || key.includes(" ")) {
      if (raw.toLowerCase().includes(key) && !raw.toLowerCase().includes(exp.toLowerCase())) {
        expandedTerms.push(exp);
      }
    }
  }

  for (const [pattern, expansion] of COLLOQUIAL_EXPANSIONS) {
    if (pattern.test(raw)) {
      expandedTerms.push(expansion);
    }
  }

  const dedupedExpansions = [...new Set(expandedTerms)];
  const semanticQuery =
    dedupedExpansions.length > 0
      ? `${raw} (${dedupedExpansions.join("; ")})`
      : raw;

  const contentTokens = rawTokens.filter((t) => !STOPWORDS.has(t));
  const coreTokens = contentTokens.length > 0 ? contentTokens : rawTokens;
  const ftsQuote = (t: string) => `"${t.replace(/"/g, "")}"`;

  // Strict FTS: all core content tokens (up to 6) must match
  const strictTokens = coreTokens.slice(0, 6);
  const ftsStrict = strictTokens.map(ftsQuote).join(" AND ");

  // Relaxed FTS: OR across core tokens + key expansion tokens
  const expTokens = dedupedExpansions
    .flatMap((e) => tokenize(e))
    .filter((t) => !STOPWORDS.has(t));
  const relaxedTokens = [...new Set([...coreTokens, ...expTokens])].slice(0, 14);
  const ftsRelaxed = relaxedTokens.map(ftsQuote).join(" OR ");

  return {
    raw,
    semanticQuery,
    expandedTerms: dedupedExpansions,
    ftsStrict,
    ftsRelaxed,
  };
}

export function renderGlossaryMarkdown(): string {
  const lines = [
    "# Singapore CPF Acronyms & Scheme Glossary",
    "",
    "| Term | Full Name | Summary |",
    "| --- | --- | --- |",
  ];
  for (const entry of CPF_GLOSSARY) {
    lines.push(`| **${entry.term}** | ${entry.expansion} | ${entry.description} |`);
  }
  return lines.join("\n");
}

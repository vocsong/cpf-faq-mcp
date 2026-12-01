import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

// Deterministic <= 64-byte ID for Cloudflare Vectorize V2 + D1 primary key
function makeDocId(url) {
  return "cpf_" + crypto.createHash("sha256").update(url.toLowerCase()).digest("hex").slice(0, 24);
}

const ROOT = path.resolve(import.meta.dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const APEX_URL =
  "https://www.cpf.gov.sg/service/webruntime/api/apex/execute?language=en-US&asGuest=true&htmlEncode=false";

const FAQ_HANDLER_CLASS = "@udd/01pIW000000HHmA";
const ARTICLE_CTRL_CLASS = "@udd/01pIW000000FpqD";

function createTurndown(withGfm = true) {
  const td = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
  });
  if (withGfm) td.use(gfm);
  td.remove(["script", "style", "noscript", "svg", "iframe", "button", "form"]);
  return td;
}

const turndown = createTurndown(true);
const turndownPlain = createTurndown(false);

function absolutizeCpfUrl(href) {
  if (!href) return null;
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:")
  ) {
    return null;
  }
  try {
    return new URL(trimmed, "https://www.cpf.gov.sg").toString();
  } catch {
    return null;
  }
}

function htmlToCleanMarkdown(html) {
  if (!html || !html.trim()) return { markdown: "", links: [] };
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);

  // Strip noisy UI widgets if present
  for (const sel of [
    "script",
    "style",
    "noscript",
    "svg",
    "nav",
    ".cmp-breadcrumb",
    ".breadcrumb",
    ".social-sharing",
    ".feedback",
    ".cmp-experiencefragment--header",
    ".cmp-experiencefragment--footer",
    "[aria-hidden='true']",
  ]) {
    for (const el of document.querySelectorAll(sel)) {
      el.remove();
    }
  }

  // Absolutize links and collect official cpf.gov.sg links
  const linkSet = new Map();
  for (const a of document.querySelectorAll("a[href]")) {
    const abs = absolutizeCpfUrl(a.getAttribute("href"));
    if (abs) {
      a.setAttribute("href", abs);
      if (abs.startsWith("https://www.cpf.gov.sg/")) {
        const label = (a.textContent || "").replace(/\s+/g, " ").trim();
        if (!linkSet.has(abs)) {
          linkSet.set(abs, label.slice(0, 120));
        }
      }
    }
  }

  let md;
  try {
    md = turndown.turndown(document.body.innerHTML);
  } catch {
    try {
      md = turndownPlain.turndown(document.body.innerHTML);
    } catch {
      md = document.body.textContent || "";
    }
  }
  md = md
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const links = [...linkSet.entries()].slice(0, 20).map(([url, text]) => ({ url, text }));
  return { markdown: md, links };
}

function makeSnippet(md, maxLen = 300) {
  const plain = md
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_`>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLen) return plain;
  const cut = plain.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 160 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

function wordCount(text) {
  return text.split(/\s+/).filter(Boolean).length;
}

let globalCooldownUntil = 0;
const MIN_REQUEST_GAP_MS = Number(process.env.CPF_DELAY_MS || 450);
const CONCURRENCY = Number(process.env.CPF_CONCURRENCY || 2);
let lastRequestAt = 0;

async function politeWait() {
  while (true) {
    const now = Date.now();
    if (now < globalCooldownUntil) {
      await new Promise((r) => setTimeout(r, globalCooldownUntil - now));
      continue;
    }
    const wait = lastRequestAt + MIN_REQUEST_GAP_MS - now;
    if (wait > 0) {
      lastRequestAt = now + wait;
      await new Promise((r) => setTimeout(r, wait));
    } else {
      lastRequestAt = now;
    }
    return;
  }
}

const AUTO_COOLDOWN = process.env.CPF_AUTO_COOLDOWN === "1";

async function fetchWithRetry(url, options = {}, retries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    await politeWait();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          "User-Agent": UA,
          ...(options.headers || {}),
        },
      });
      clearTimeout(timer);
      if (res.status === 403 || res.status === 429) {
        const backoff = AUTO_COOLDOWN ? 615_000 : 15_000 * attempt;
        console.warn(
          `   [${new Date().toISOString()}] HTTP ${res.status} on ${url} — waiting ${Math.round(backoff / 1000)}s before retry ${attempt}/${retries}...`,
        );
        globalCooldownUntil = Math.max(globalCooldownUntil, Date.now() + backoff);
        throw new Error(`HTTP ${res.status}`);
      }
      if (res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res;
    } catch (err) {
      lastErr = err;
      const delay = 800 * attempt * attempt + Math.floor(Math.random() * 350);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

async function callApex(classname, method, params) {
  const res = await fetchWithRetry(APEX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      namespace: "",
      classname,
      method,
      isContinuation: false,
      params,
      cacheable: false,
    }),
  });
  if (!res.ok) throw new Error(`Apex ${method} HTTP ${res.status}`);
  const data = await res.json();
  return data.returnValue;
}

async function fetchSitemapEntries(url) {
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`Sitemap ${url} HTTP ${res.status}`);
  const xml = await res.text();
  const entries = [];
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const block = match[1];
    const loc = block.match(/<loc>(.*?)<\/loc>/)?.[1]?.trim();
    const lastmod = block.match(/<lastmod>(.*?)<\/lastmod>/)?.[1]?.trim() || "";
    if (loc) entries.push({ url: loc, lastmod });
  }
  return entries;
}

async function fetchServiceTaxonomy() {
  console.log("1. Fetching official Member & Employer FAQ taxonomy...");
  const slugMeta = new Map();
  const categoriesSummary = [];

  for (const profile of ["member", "employer"]) {
    const catRes = await callApex(FAQ_HANDLER_CLASS, "getCategories", { profile });
    const cats = catRes?.categoryList || [];
    for (const cat of cats) {
      const catUrl = cat.categoryUrl || "";
      const apiName = new URL("https://www.cpf.gov.sg" + catUrl).searchParams.get("category");
      if (!apiName) continue;
      const subTree = await callApex(FAQ_HANDLER_CLASS, "getSubCategories", {
        profile,
        levelOneCategory: apiName,
        searchTerm: "",
        COMMUNITYURL: "service",
      });

      const subNames = [];
      let catArticleCount = 0;

      const recordArticles = (articles, pathParts) => {
        if (!Array.isArray(articles)) return;
        const subPath = pathParts.filter(Boolean).join(" > ");
        for (const art of articles) {
          const rawUrl = art.ArticleUrl || "";
          const slug = rawUrl.split("/").filter(Boolean).pop();
          if (!slug) continue;
          catArticleCount++;
          const key = slug.toLowerCase();
          if (!slugMeta.has(key)) {
            slugMeta.set(key, {
              audience: profile,
              category: cat.categoryName,
              subcategory: subPath,
            });
          }
        }
      };

      for (const l3 of Array.isArray(subTree) ? subTree : []) {
        const l3Name = l3.level3NameDONE || "";
        if (l3Name) subNames.push(l3Name);
        recordArticles(l3.ArticlesListLevelThreeDONE, [l3Name]);
        for (const l4 of l3.level4WrapperListDONE || []) {
          const l4Name = l4.level4NameDONE || "";
          recordArticles(l4.ArticlesListLevelFourDONE, [l3Name, l4Name]);
          for (const l5 of l4.level5WrapperListDONE || []) {
            const l5Name = l5.level5NameDONE || "";
            recordArticles(l5.ArticlesListLevelFiveDONE, [l3Name, l4Name, l5Name]);
          }
        }
      }

      categoriesSummary.push({
        audience: profile,
        category: cat.categoryName,
        apiName,
        shortDescription: cat.shortDescription || "",
        subcategories: [...new Set(subNames)],
        mappedArticles: catArticleCount,
      });
      console.log(
        `   [${profile}] ${cat.categoryName}: ${catArticleCount} mapped articles (${subNames.length} sections)`,
      );
    }
  }

  return { slugMeta, categoriesSummary };
}

async function runPool(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  let completed = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await workerFn(items[idx], idx);
      completed++;
      if (completed % 200 === 0 || completed === items.length) {
        console.log(`   progress: ${completed}/${items.length}`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

function classifyMainSiteUrl(urlStr) {
  const p = new URL(urlStr).pathname;
  const rules = [
    { prefix: "/member/infohub/cpf-clarifies/policy-faqs/", doc_type: "policy_faq", audience: "member", category: "Policy FAQs" },
    { prefix: "/member/infohub/cpf-clarifies/clarifications/", doc_type: "clarification", audience: "member", category: "CPF Clarifies" },
    { prefix: "/member/growing-your-savings/", doc_type: "guide", audience: "member", category: "Growing Your Savings" },
    { prefix: "/member/retirement-income/", doc_type: "guide", audience: "member", category: "Retirement Income" },
    { prefix: "/member/home-ownership/", doc_type: "guide", audience: "member", category: "Home Ownership" },
    { prefix: "/member/healthcare-financing/", doc_type: "guide", audience: "member", category: "Healthcare Financing" },
    { prefix: "/member/account-services/", doc_type: "guide", audience: "member", category: "Account Services" },
    { prefix: "/member/plan-with-cpf/", doc_type: "guide", audience: "member", category: "Plan with CPF" },
    { exact: "/member/cpf-overview", doc_type: "guide", audience: "member", category: "CPF Overview" },
    { exact: "/member/education-loan-scheme", doc_type: "guide", audience: "member", category: "Other Schemes" },
    { prefix: "/employer/employer-obligations/", doc_type: "guide", audience: "employer", category: "Employer Obligations" },
    { prefix: "/employer/platform-operators/", doc_type: "guide", audience: "employer", category: "Platform Operator" },
    { prefix: "/employer/making-cpf-contributions/", doc_type: "guide", audience: "employer", category: "Making CPF Contributions" },
    { prefix: "/employer/compliance-and-rectifications/", doc_type: "guide", audience: "employer", category: "Compliance and Rectifications" },
    { prefix: "/employer/corporate-service-buyers/", doc_type: "guide", audience: "employer", category: "Corporate Service Buyers" },
    { exact: "/employer/making-voluntary-contributions", doc_type: "guide", audience: "employer", category: "Making Voluntary CPF Contributions" },
  ];

  for (const r of rules) {
    if (r.exact && p === r.exact) {
      return { ...r, subcategory: "" };
    }
    if (r.prefix && p.startsWith(r.prefix) && p.length > r.prefix.length) {
      const rest = p.slice(r.prefix.length).split("/").filter(Boolean);
      const sub =
        rest.length > 1
          ? rest
              .slice(0, -1)
              .map((s) =>
                s
                  .split("-")
                  .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                  .join(" "),
              )
              .join(" > ")
          : "";
      return { ...r, subcategory: sub };
    }
  }
  return null;
}

async function main() {
  const fromCacheOnly = process.argv.includes("--from-cache");
  const skipServiceFetch = process.argv.includes("--skip-service-fetch");
  const maxNewArg = process.argv.find((a) => a.startsWith("--max-new="));
  const maxNewFetches = maxNewArg ? Number(maxNewArg.split("=")[1]) : Infinity;
  const scrapedAt = new Date().toISOString();

  const taxCachePath = path.join(DATA_DIR, "taxonomy-cache.json");
  const serviceSitemapCachePath = path.join(DATA_DIR, "service-sitemap-cache.json");
  const mainSitemapCachePath = path.join(DATA_DIR, "main-sitemap-cache.json");
  const serviceCachePath = path.join(DATA_DIR, "service-faqs-cache.json");
  const mainCachePath = path.join(DATA_DIR, "main-pages-cache.json");

  let slugMeta = new Map();
  let categoriesSummary = [];
  if (fs.existsSync(taxCachePath)) {
    const saved = JSON.parse(fs.readFileSync(taxCachePath, "utf8"));
    slugMeta = new Map(saved.slugMetaEntries || []);
    categoriesSummary = saved.categoriesSummary || [];
    console.log(`1. Loaded cached taxonomy (${slugMeta.size} mapped slugs).`);
  } else if (!fromCacheOnly) {
    const tax = await fetchServiceTaxonomy();
    slugMeta = tax.slugMeta;
    categoriesSummary = tax.categoriesSummary;
    fs.writeFileSync(
      taxCachePath,
      JSON.stringify({
        slugMetaEntries: [...slugMeta.entries()],
        categoriesSummary,
      }),
      "utf8",
    );
  }

  // 2. Service FAQs from sitemap-webarticle-1.xml
  let serviceEntries = [];
  if (fs.existsSync(serviceSitemapCachePath)) {
    serviceEntries = JSON.parse(fs.readFileSync(serviceSitemapCachePath, "utf8"));
    console.log(`2. Loaded cached Service FAQ sitemap (${serviceEntries.length} URLs).`);
  } else if (!fromCacheOnly) {
    console.log("2. Fetching Service FAQ sitemap...");
    serviceEntries = await fetchSitemapEntries(
      "https://www.cpf.gov.sg/service/sitemap-webarticle-1.xml",
    );
    fs.writeFileSync(serviceSitemapCachePath, JSON.stringify(serviceEntries), "utf8");
    console.log(`   Found ${serviceEntries.length} Service FAQ URLs.`);
  }

  // Resumable cache for Service FAQs
  const serviceCache = fs.existsSync(serviceCachePath)
    ? JSON.parse(fs.readFileSync(serviceCachePath, "utf8"))
    : {};

  if (fromCacheOnly && serviceEntries.length === 0) {
    serviceEntries = Object.keys(serviceCache).map((slug) => ({
      url: `https://www.cpf.gov.sg/service/article/${slug}`,
      lastmod: "",
    }));
  }

  const serviceErrors = [];
  const serviceDocs = [];

  let newServiceFetches = 0;
  let consecutiveFailures = 0;
  let abortedForCooldown = false;

  await runPool(serviceEntries, CONCURRENCY, async (entry) => {
    const slug = entry.url.split("/").filter(Boolean).pop();
    if (!slug) return;
    const cacheKey = slug.toLowerCase();
    let art = serviceCache[cacheKey];
    if (!art) {
      if (fromCacheOnly || skipServiceFetch || abortedForCooldown || newServiceFetches >= maxNewFetches) return;
      try {
        const ret = await callApex(ARTICLE_CTRL_CLASS, "getArticle", {
          articleURL: slug,
          previewArticleId: null,
          referrerPage: "",
          currentPageURL: entry.url,
        });
        art = Array.isArray(ret) && ret.length > 0 ? ret[0] : null;
        if (art) {
          serviceCache[cacheKey] = art;
          newServiceFetches++;
          consecutiveFailures = 0;
          if (newServiceFetches % 50 === 0) {
            fs.writeFileSync(serviceCachePath, JSON.stringify(serviceCache), "utf8");
          }
        }
      } catch (err) {
        serviceErrors.push({ url: entry.url, error: String(err) });
        consecutiveFailures++;
        if (consecutiveFailures >= 6) {
          abortedForCooldown = true;
          console.error("   Stopping early after 6 consecutive errors (WAF cooldown). Progress saved.");
        }
        return;
      }
    }
    if (!art || !art.Question) return;

    const { markdown, links } = htmlToCleanMarkdown(art.Answer || "");
    if (!markdown || markdown.length < 15) return;

    const tax = slugMeta.get(cacheKey);
    const rawProfile = (art.Profile || "").toLowerCase();
    const audience =
      tax?.audience ||
      (rawProfile.includes("employer")
        ? "employer"
        : rawProfile.includes("member")
          ? "member"
          : "general");
    const category = tax?.category || (audience === "employer" ? "Employer General" : "General CPF FAQs");
    const subcategory = tax?.subcategory || "";

    serviceDocs.push({
      id: makeDocId(entry.url),
      slug,
      doc_type: "faq",
      audience,
      category,
      subcategory,
      title: art.Question.replace(/\s+/g, " ").trim(),
      content_md: markdown,
      snippet: makeSnippet(markdown),
      url: entry.url,
      last_modified: entry.lastmod ? entry.lastmod.slice(0, 10) : "",
      scraped_at: scrapedAt,
      word_count: wordCount(markdown),
      links,
    });
  });

  fs.writeFileSync(serviceCachePath, JSON.stringify(serviceCache), "utf8");
  console.log(
    `   Parsed ${serviceDocs.length} Service FAQs (${serviceErrors.length} errors).`,
  );

  // 3. Main site Policy FAQs, Clarifications, and Official Scheme Guides
  let mainEntries = [];
  if (fs.existsSync(mainSitemapCachePath)) {
    mainEntries = JSON.parse(fs.readFileSync(mainSitemapCachePath, "utf8"));
    console.log(`3. Loaded cached main sitemap (${mainEntries.length} URLs).`);
  } else if (!fromCacheOnly && !abortedForCooldown) {
    console.log("3. Fetching main cpf.gov.sg sitemap for Policy FAQs & Official Guides...");
    mainEntries = await fetchSitemapEntries("https://www.cpf.gov.sg/sitemap.xml");
    fs.writeFileSync(mainSitemapCachePath, JSON.stringify(mainEntries), "utf8");
  }
  const selectedMain = mainEntries
    .map((e) => ({ ...e, meta: classifyMainSiteUrl(e.url) }))
    .filter((e) => e.meta !== null);
  console.log(`   Selected ${selectedMain.length} high-value Policy FAQ / Clarification / Guide URLs.`);

  const mainCache = fs.existsSync(mainCachePath)
    ? JSON.parse(fs.readFileSync(mainCachePath, "utf8"))
    : {};

  const mainErrors = [];
  const mainDocs = [];

  let newMainFetches = 0;
  let mainConsecutiveErrors = 0;
  let mainAborted = false;
  await runPool(selectedMain, CONCURRENCY, async (entry) => {
    const p = new URL(entry.url).pathname;
    const rawSlug = p.replace(/^\/+/, "").replace(/\//g, "--");
    let cached = mainCache[entry.url];
    if (!cached) {
      if (fromCacheOnly || abortedForCooldown || mainAborted) return;
      try {
        const res = await fetchWithRetry(entry.url);
        if (!res.ok) {
          mainErrors.push({ url: entry.url, error: `HTTP ${res.status}` });
          mainConsecutiveErrors++;
          if (mainConsecutiveErrors >= 6) mainAborted = true;
          return;
        }
        const html = await res.text();
        const { document } = parseHTML(html);
        const titleRaw =
          document.querySelector("h1")?.textContent?.replace(/\s+/g, " ").trim() ||
          document.querySelector("title")?.textContent?.replace(/^CPFB\s*\|\s*/i, "").replace(/\s+/g, " ").trim() ||
          "";
        const mainEl = document.querySelector("main") || document.body;
        const { markdown, links } = htmlToCleanMarkdown(mainEl?.innerHTML || "");
        cached = { title: titleRaw, markdown, links };
        mainCache[entry.url] = cached;
        newMainFetches++;
        mainConsecutiveErrors = 0;
        if (newMainFetches % 25 === 0) {
          fs.writeFileSync(mainCachePath, JSON.stringify(mainCache), "utf8");
        }
      } catch (err) {
        mainErrors.push({ url: entry.url, error: String(err) });
        mainConsecutiveErrors++;
        if (mainConsecutiveErrors >= 6) mainAborted = true;
        return;
      }
    }
    if (!cached || !cached.title || !cached.markdown || cached.markdown.length < 120) {
      return;
    }

    // Cap huge guide markdown cleanly at 18k chars to keep D1 & MCP responses fast and bounded
    const contentMd =
      cached.markdown.length > 18000
        ? cached.markdown.slice(0, 18000) + `\n\n… *(Truncated; read the full page at ${entry.url})*`
        : cached.markdown;

    mainDocs.push({
      id: makeDocId(entry.url),
      slug: `${entry.meta.doc_type}--${rawSlug}`,
      doc_type: entry.meta.doc_type,
      audience: entry.meta.audience,
      category: entry.meta.category,
      subcategory: entry.meta.subcategory,
      title: cached.title,
      content_md: contentMd,
      snippet: makeSnippet(contentMd),
      url: entry.url,
      last_modified: entry.lastmod ? entry.lastmod.slice(0, 10) : "",
      scraped_at: scrapedAt,
      word_count: wordCount(contentMd),
      links: cached.links || [],
    });
  });

  fs.writeFileSync(mainCachePath, JSON.stringify(mainCache), "utf8");
  console.log(`   Parsed ${mainDocs.length} main-site docs (${mainErrors.length} errors).`);

  // Deduplicate by slug & url
  const seenUrls = new Set();
  const seenSlugs = new Set();
  const allDocs = [];
  for (const doc of [...serviceDocs, ...mainDocs]) {
    const uKey = doc.url.toLowerCase();
    const sKey = doc.slug.toLowerCase();
    if (seenUrls.has(uKey) || seenSlugs.has(sKey)) continue;
    seenUrls.add(uKey);
    seenSlugs.add(sKey);
    allDocs.push(doc);
  }

  // Compute corpus stats & taxonomy
  const byType = {};
  const byAudience = {};
  const byCategory = {};
  for (const d of allDocs) {
    byType[d.doc_type] = (byType[d.doc_type] || 0) + 1;
    byAudience[d.audience] = (byAudience[d.audience] || 0) + 1;
    const catKey = `${d.audience}::${d.category}`;
    byCategory[catKey] = (byCategory[catKey] || 0) + 1;
  }

  const corpus = {
    scrapedAt,
    totalDocs: allDocs.length,
    counts: { byType, byAudience, byCategory },
    categoriesSummary,
    errors: { service: serviceErrors.length, main: mainErrors.length },
    docs: allDocs,
  };

  const outPath = path.join(DATA_DIR, "corpus.json");
  fs.writeFileSync(outPath, JSON.stringify(corpus), "utf8");
  console.log("\n=== SCRAPE COMPLETE ===");
  console.log("Total documents:", allDocs.length);
  console.log("By type:", byType);
  console.log("By audience:", byAudience);
  console.log("Saved to:", outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

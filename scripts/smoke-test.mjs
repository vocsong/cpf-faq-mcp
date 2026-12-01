const ENDPOINT = process.argv[2] || "https://cpf-faq.vocs.io/mcp";

async function rpc(method, params = {}, id = 1) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

async function main() {
  console.log(`Testing MCP endpoint: ${ENDPOINT}\n`);

  const healthUrl = ENDPOINT.replace(/\/mcp\/?$/, "/health");
  const health = await (await fetch(healthUrl)).json();
  console.log("1. /health:", JSON.stringify(health));

  const init = await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "cpf-smoke-test", version: "1.0.0" },
  }, 1);
  console.log("2. initialize:", init.result?.serverInfo, "capabilities:", Object.keys(init.result?.capabilities || {}));

  const tools = await rpc("tools/list", {}, 2);
  console.log("3. tools:", (tools.result?.tools || []).map((t) => t.name));

  const resources = await rpc("resources/list", {}, 3);
  console.log("4. resources:", (resources.result?.resources || []).map((r) => r.uri));

  const prompts = await rpc("prompts/list", {}, 4);
  console.log("5. prompts:", (prompts.result?.prompts || []).map((p) => p.name));

  const testQueries = [
    "SA closed at 55 where does my money go",
    "can I use MediSave for my parent's outpatient scan",
    "platform worker CPF contribution rates",
    "what is the Basic Healthcare Sum",
    "how to make a CPF nomination",
  ];

  console.log("\n6. Executive test queries:");
  let reqId = 10;
  for (const q of testQueries) {
    const r = await rpc("tools/call", {
      name: "search_cpf_faq",
      arguments: { query: q, limit: 3 },
    }, reqId++);
    const payload = JSON.parse(r.result.content[0].text);
    console.log(`\n   Q: "${q}" [${payload.retrieval_mode}]`);
    for (const hit of payload.results) {
      console.log(`      - (${hit.score}) [${hit.doc_type}/${hit.audience}] ${hit.title}`);
      console.log(`        ${hit.url}`);
    }
  }

  // Test get_cpf_faq + find_related_cpf_faqs on the first result
  const firstSearch = await rpc("tools/call", {
    name: "search_cpf_faq",
    arguments: { query: "CPF LIFE plans", limit: 1 },
  }, 99);
  const firstSlug = JSON.parse(firstSearch.result.content[0].text).results[0]?.slug;
  if (firstSlug) {
    const full = await rpc("tools/call", {
      name: "get_cpf_faq",
      arguments: { identifiers: [firstSlug] },
    }, 100);
    const fullPayload = JSON.parse(full.result.content[0].text);
    console.log(`\n7. get_cpf_faq("${firstSlug}"): ${fullPayload.docs[0]?.word_count} words, ${fullPayload.docs[0]?.official_links?.length} official links`);

    const rel = await rpc("tools/call", {
      name: "find_related_cpf_faqs",
      arguments: { identifier: firstSlug, limit: 3 },
    }, 101);
    const relPayload = JSON.parse(rel.result.content[0].text);
    console.log(`8. find_related_cpf_faqs("${firstSlug}"):`, relPayload.related.map((x) => `${x.title} (${x.relation})`));
  }

  console.log("\nALL SMOKE CHECKS PASSED!");
}

main().catch((err) => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});

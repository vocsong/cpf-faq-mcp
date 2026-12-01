import { execFileSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

function runNode(scriptRel, args = [], extraEnv = {}) {
  console.log(`\n=== Running ${scriptRel} ${args.join(" ")} ===`);
  execFileSync(process.execPath, [path.join(ROOT, scriptRel), ...args], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
}

runNode("scripts/scrape-cpf.mjs", [], {
  CPF_CONCURRENCY: process.env.CPF_CONCURRENCY || "1",
  CPF_DELAY_MS: process.env.CPF_DELAY_MS || "550",
  CPF_AUTO_COOLDOWN: "1",
});
runNode("scripts/build-seed-sql.mjs", ["--local", "--remote"]);
runNode("scripts/embed-and-upsert.mjs", ["--upsert"]);
runNode("scripts/smoke-test.mjs", ["https://cpf-faq.vocs.io/mcp"]);

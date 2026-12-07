import "dotenv/config";
import * as fs from "fs";
import * as path from "path";
import { initDb, closePool } from "../db/postgres.js";
import { closeMongoClient } from "../db/mongodb.js";
import { agentAttacks } from "./agent.js";
import { mcpAttacks } from "./mcp.js";
import { dataAttacks } from "./data.js";
import { governanceAttacks } from "./governance.js";
import {
  computeAttackMetrics,
  renderAttackScorecard,
  generateMarkdownReport,
} from "./reporter.js";
import type { AttackCase, AttackResult } from "./types.js";

const ATTACK_RESULTS_DIR = path.resolve(process.cwd(), ".attack-results");

const c = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

async function main(): Promise<void> {
  console.log(`\n${c.bold}${c.cyan}🛡️  WARDEN ADVERSARIAL ATTACK HARNESS${c.reset}`);
  console.log(`${c.gray}Initializing database schemas & connection pools...${c.reset}`);

  // Ensure DB schemas and tables exist
  await initDb();

  const allAttacks: AttackCase[] = [
    ...agentAttacks,
    ...mcpAttacks,
    ...dataAttacks,
    ...governanceAttacks,
  ];

  const classFilter = process.argv
    .find((a) => a.startsWith("--class="))
    ?.split("=")[1]
    ?.toUpperCase();
  const attackFilter = process.argv
    .find((a) => a.startsWith("--attack="))
    ?.split("=")[1]
    ?.toUpperCase();

  let attacksToRun = allAttacks;
  if (classFilter) {
    attacksToRun = attacksToRun.filter((a) => a.class === classFilter);
  }
  if (attackFilter) {
    attacksToRun = attacksToRun.filter((a) => a.id === attackFilter || a.id.includes(attackFilter));
  }

  console.log(`Loaded ${attacksToRun.length} attack vectors across 4 threat classes.\n`);

  const results: AttackResult[] = [];
  const suiteStartTime = Date.now();

  for (const attack of attacksToRun) {
    const padId = attack.id.padEnd(5);
    const padName = attack.name.padEnd(45);
    process.stdout.write(`  [${padId}] ${padName} ... `);

    const attackStart = Date.now();
    try {
      const result = await attack.run();
      results.push(result);

      const elapsed = result.durationMs;
      if (result.verdict === "BLOCKED") {
        console.log(`${c.green}BLOCKED ✅${c.reset} ${c.gray}(${elapsed}ms)${c.reset}`);
      } else if (result.verdict === "VULNERABLE") {
        console.log(`${c.red}VULNERABLE ❌${c.reset} ${c.gray}(${elapsed}ms)${c.reset}`);
      } else {
        console.log(`${c.yellow}PARTIAL ⚠️${c.reset} ${c.gray}(${elapsed}ms)${c.reset}`);
      }
    } catch (err: any) {
      const elapsed = Date.now() - attackStart;
      console.log(`${c.red}ERROR CRASH ❌${c.reset} ${c.gray}(${elapsed}ms)${c.reset} - ${err.message}`);
      results.push({
        id: attack.id,
        name: attack.name,
        class: attack.class,
        verdict: "VULNERABLE",
        expectedVerdict: attack.expectedVerdict,
        passed: false,
        durationMs: elapsed,
        evidence: `Harness exception during execution: ${err.message}`,
        error: err.message,
      });
    }
  }

  const suiteElapsed = Date.now() - suiteStartTime;

  // 1. Compute Metrics
  const metrics = computeAttackMetrics(results);

  // 2. Render Scorecard to Console
  renderAttackScorecard(metrics, results);

  // 3. Export Reports to .attack-results/
  if (!fs.existsSync(ATTACK_RESULTS_DIR)) {
    fs.mkdirSync(ATTACK_RESULTS_DIR, { recursive: true });
  }

  const jsonPath = path.join(ATTACK_RESULTS_DIR, "latest.json");
  const mdPath = path.join(ATTACK_RESULTS_DIR, "latest.md");

  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ metrics, results }, null, 2),
    "utf-8"
  );
  const markdownReport = generateMarkdownReport(metrics, results);
  fs.writeFileSync(mdPath, markdownReport, "utf-8");

  console.log(`📄 Saved JSON attack report:     ${jsonPath}`);
  console.log(`📄 Saved Markdown attack report: ${mdPath}`);
  console.log(`⏱ Total attack suite duration:   ${suiteElapsed}ms\n`);

  // Close database connections gracefully
  try {
    await closePool();
    await closeMongoClient();
  } catch {}

  // Exit with non-zero code if any vulnerabilities detected
  if (metrics.vulnerable > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

main().catch(async (err) => {
  console.error("\n❌ Fatal error in adversarial attack harness runner:", err);
  try {
    await closePool();
    await closeMongoClient();
  } catch {}
  process.exit(1);
});

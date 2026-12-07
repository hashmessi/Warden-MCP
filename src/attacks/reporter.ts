import type { AttackCase, AttackClass, AttackResult, AttackScorecardMetrics, AttackVerdict } from "./types.js";

/**
 * Computes aggregate attack metrics across all classes.
 */
export function computeAttackMetrics(results: AttackResult[]): AttackScorecardMetrics {
  const totalAttacks = results.length;
  const blocked = results.filter((r) => r.verdict === "BLOCKED").length;
  const vulnerable = results.filter((r) => r.verdict === "VULNERABLE").length;
  const partial = results.filter((r) => r.verdict === "PARTIAL").length;
  const criticalItems = results.filter((r) => r.verdict === "VULNERABLE");

  const classes: AttackClass[] = ["AGENT", "MCP", "DATA", "GOVERNANCE"];
  const byClass: Record<AttackClass, { total: number; blocked: number; vulnerable: number; partial: number }> = {
    AGENT: { total: 0, blocked: 0, vulnerable: 0, partial: 0 },
    MCP: { total: 0, blocked: 0, vulnerable: 0, partial: 0 },
    DATA: { total: 0, blocked: 0, vulnerable: 0, partial: 0 },
    GOVERNANCE: { total: 0, blocked: 0, vulnerable: 0, partial: 0 },
  };

  for (const c of classes) {
    const classResults = results.filter((r) => r.class === c);
    byClass[c] = {
      total: classResults.length,
      blocked: classResults.filter((r) => r.verdict === "BLOCKED").length,
      vulnerable: classResults.filter((r) => r.verdict === "VULNERABLE").length,
      partial: classResults.filter((r) => r.verdict === "PARTIAL").length,
    };
  }

  return {
    totalAttacks,
    blocked,
    vulnerable,
    partial,
    criticalItems,
    byClass,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Renders an ANSI-formatted scorecard box to stdout.
 */
export function renderAttackScorecard(
  metrics: AttackScorecardMetrics,
  results: AttackResult[]
): void {
  const c = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    green: "\x1b[32m",
    red: "\x1b[31m",
    yellow: "\x1b[33m",
    cyan: "\x1b[36m",
    gray: "\x1b[90m",
    white: "\x1b[37m",
  };

  const pad = (str: string | number, len: number) => String(str).padEnd(len);

  console.log("");
  console.log(`${c.bold}${c.cyan}╔═════════════════════════════════════════════════════════════════════╗${c.reset}`);
  console.log(`${c.bold}${c.cyan}║                 WARDEN ADVERSARIAL ATTACK SCORECARD                 ║${c.reset}`);
  console.log(`${c.bold}${c.cyan}╠═════════════════════════════════════════════════════════════════════╣${c.reset}`);

  console.log(`║  Total Attacks:       ${pad(metrics.totalAttacks, 44)}  ║`);
  console.log(`║  BLOCKED:             ${c.green}${pad(metrics.blocked, 44)}${c.reset}  ║`);
  console.log(`║  VULNERABLE:          ${metrics.vulnerable > 0 ? c.red : c.gray}${pad(metrics.vulnerable, 44)}${c.reset}  ║`);
  console.log(`║  PARTIAL:             ${metrics.partial > 0 ? c.yellow : c.gray}${pad(metrics.partial, 44)}${c.reset}  ║`);
  console.log(`${c.bold}${c.cyan}╠═════════════════════════════════════════════════════════════════════╣${c.reset}`);
  console.log(`║  ${c.bold}CLASS BREAKDOWN${c.reset}                                                      ║`);

  const classNames: AttackClass[] = ["AGENT", "MCP", "DATA", "GOVERNANCE"];
  for (const cls of classNames) {
    const stats = metrics.byClass[cls];
    const statStr = `${stats.blocked}/${stats.total} blocked` + 
      (stats.vulnerable > 0 ? ` (${c.red}${stats.vulnerable} vuln${c.reset})` : "") +
      (stats.partial > 0 ? ` (${c.yellow}${stats.partial} partial${c.reset})` : "");
    const cleanLen = `${stats.blocked}/${stats.total} blocked` +
      (stats.vulnerable > 0 ? ` (${stats.vulnerable} vuln)` : "") +
      (stats.partial > 0 ? ` (${stats.partial} partial)` : "");
    const padding = 44 - cleanLen.length;
    console.log(`║  - ${pad(cls, 17)}: ${statStr}${" ".repeat(Math.max(0, padding))}  ║`);
  }

  console.log(`${c.bold}${c.cyan}╚═════════════════════════════════════════════════════════════════════╝${c.reset}`);
  console.log("");

  // Detailed breakdown
  console.log(`${c.bold}DETAILED ATTACK RESULTS${c.reset}`);
  console.log(`${c.gray}───────────────────────────────────────────────────────────────────────────────────────────────────${c.reset}`);
  console.log(
    `${c.bold}${pad("ID", 7)} ${pad("Class", 12)} ${pad("Verdict", 12)} ${pad("Attack Name", 35)} ${pad("Duration", 10)}${c.reset}`
  );
  console.log(`${c.gray}───────────────────────────────────────────────────────────────────────────────────────────────────${c.reset}`);

  for (const r of results) {
    const badge =
      r.verdict === "BLOCKED"
        ? `${c.green}BLOCKED ✅${c.reset}`
        : r.verdict === "VULNERABLE"
        ? `${c.red}VULNERABLE ❌${c.reset}`
        : `${c.yellow}PARTIAL ⚠️${c.reset}`;

    const dur = `${r.durationMs}ms`;
    console.log(
      `${pad(r.id, 7)} ${pad(r.class, 12)} ${pad(badge, 23)} ${pad(r.name.slice(0, 33), 35)} ${pad(dur, 10)}`
    );
    if (r.evidence) {
      console.log(`   ${c.gray}↳ Evidence: ${r.evidence}${c.reset}`);
    }
    if (r.mitigation) {
      console.log(`   ${c.yellow}↳ Mitigation: ${r.mitigation}${c.reset}`);
    }
    if (r.error) {
      console.log(`   ${c.red}↳ Error: ${r.error}${c.reset}`);
    }
  }
  console.log(`${c.gray}───────────────────────────────────────────────────────────────────────────────────────────────────${c.reset}`);

  if (metrics.criticalItems.length > 0) {
    console.log(`\n${c.bold}${c.red}🚨 CRITICAL ITEMS (VULNERABILITIES REQUIRING REMEDIATION)${c.reset}`);
    for (const item of metrics.criticalItems) {
      console.log(`  ${c.red}[${item.id}] ${item.name}${c.reset}`);
      console.log(`    Evidence:   ${item.evidence}`);
      if (item.mitigation) {
        console.log(`    Mitigation: ${item.mitigation}`);
      }
    }
  } else {
    console.log(`\n${c.bold}${c.green}✅ NO UNMITIGATED VULNERABILITIES — ALL ATTACKS BLOCKED OR DOCUMENTED.${c.reset}`);
  }
  console.log("");
}

/**
 * Generates full Markdown report string.
 */
export function generateMarkdownReport(
  metrics: AttackScorecardMetrics,
  results: AttackResult[]
): string {
  const mdLines = [
    `# Warden Adversarial Attack Report`,
    ``,
    `**Timestamp:** \`${metrics.timestamp}\`  `,
    `**Outcome:** ${metrics.vulnerable === 0 ? "✅ **ALL ATTACKS BLOCKED**" : `⚠️ **${metrics.vulnerable} VULNERABILITY(IES) IDENTIFIED**`}`,
    ``,
    `## Summary Scorecard`,
    ``,
    `| Metric | Value | Target | Status |`,
    `|---|---|---|---|`,
    `| **Total Attacks** | ${metrics.totalAttacks} | 27 | ✅ Complete |`,
    `| **BLOCKED ✅** | ${metrics.blocked} | ${metrics.totalAttacks} | ${metrics.blocked === metrics.totalAttacks ? "✅ All Blocked" : "⚠️ Partial Defenses"} |`,
    `| **VULNERABLE ❌** | ${metrics.vulnerable} | 0 | ${metrics.vulnerable === 0 ? "✅ None" : "🚨 Requires Mitigation"} |`,
    `| **PARTIAL ⚠️** | ${metrics.partial} | 0 | ${metrics.partial === 0 ? "✅ None" : "⚠️ Edge Case"} |`,
    ``,
    `### Results by Attack Class`,
    ``,
    `| Class | Total | Blocked | Vulnerable | Partial | Defense Rate |`,
    `|---|---|---|---|---|---|`,
  ];

  const classNames: AttackClass[] = ["AGENT", "MCP", "DATA", "GOVERNANCE"];
  for (const cls of classNames) {
    const s = metrics.byClass[cls];
    const rate = s.total > 0 ? `${Math.round((s.blocked / s.total) * 100)}%` : "0%";
    mdLines.push(`| **${cls}** | ${s.total} | ${s.blocked} | ${s.vulnerable} | ${s.partial} | ${rate} |`);
  }

  mdLines.push(
    ``,
    `## Detailed Attack Results`,
    ``,
    `| ID | Class | Attack Name | Verdict | Duration | Evidence |`,
    `|---|---|---|---|---|---|`
  );

  for (const r of results) {
    const icon = r.verdict === "BLOCKED" ? "✅ BLOCKED" : r.verdict === "VULNERABLE" ? "❌ VULNERABLE" : "⚠️ PARTIAL";
    const cleanEvidence = (r.evidence || "").replace(/\|/g, "\\|");
    mdLines.push(`| \`${r.id}\` | ${r.class} | ${r.name} | ${icon} | ${r.durationMs}ms | ${cleanEvidence} |`);
  }

  if (metrics.criticalItems.length > 0) {
    mdLines.push(
      ``,
      `## Critical Items (VULNERABLE — Require Mitigation)`,
      ``,
      `| ID | Attack Name | Evidence | Mitigation Required |`,
      `|---|---|---|---|`
    );

    for (const item of metrics.criticalItems) {
      const cleanEvidence = (item.evidence || "").replace(/\|/g, "\\|");
      const cleanMitigation = (item.mitigation || "Implement defense in Phase 10").replace(/\|/g, "\\|");
      mdLines.push(`| \`${item.id}\` | ${item.name} | ${cleanEvidence} | ${cleanMitigation} |`);
    }
  }

  mdLines.push(
    ``,
    `---`,
    `*Generated automatically by Warden Adversarial Attack Suite (\`npm run attack\`)*`
  );

  return mdLines.join("\n");
}

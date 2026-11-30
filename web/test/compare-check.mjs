// Checks web/compare/opb.js, the Certify tab's comparison of two OPB
// encodings: the normal form on hand-written cases, and, if $CPS and
// $CAKE_PB_CP name a native cps and cake_pb_cp, the examples in
// web/pkg/models encoded by both. Those whose constraints CakePB-CP encodes
// as cps does must match; nonogram_row (regular, not yet) must not. With
// $GCS_SCP_CASES (a directory of .scp files) it also reports how every case
// there compares, failing only on statements it cannot read.
//
// Usage: [CPS=<cps> CAKE_PB_CP=<cake_pb_cp> [GCS_SCP_CASES=<dir>]] node web/test/compare-check.mjs
// Exit status 1 on any failure.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareOpb, normalise, parseOpb } from "../compare/opb.js";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const normal = (text) => normalise(parseOpb(text).constraints[0]);
const same = (a, b) => JSON.stringify(normal(a)) === JSON.stringify(normal(b));

check("normal: term order", same("1 x 2 y >= 1 ;", "2 y 1 x >= 1 ;"));
check("normal: <= is a negated >=", same("@a 1 x 2 y <= 2 ;", "@a -1 x -2 y >= -2 ;"), normal("1 x 2 y <= 2 ;").join());
check("normal: a negative coefficient is a negated literal", same("-1 x 1 y >= 0 ;", "1 ~x 1 y >= 1 ;"), normal("-1 x 1 y >= 0 ;").join());
check("normal: zero terms dropped", same("1 x 0 ~z >= 1 ;", "1 x >= 1 ;"));
check("normal: x and ~x merged", same("2 x 1 ~x >= 2 ;", "1 x >= 1 ;"), normal("2 x 1 ~x >= 2 ;").join());
check("normal: saturated at the degree", same("5 x 1 y >= 2 ;", "2 x 1 y >= 2 ;"));
check("normal: divided by the common divisor", same("2 x 4 y >= 3 ;", "1 x 2 y >= 2 ;"), normal("2 x 4 y >= 3 ;").join());
check("normal: always true", normal("1 x >= 0 ;")[0] === ">= 0 (always true)");
check("normal: = is both directions", normal("1 x 1 y = 1 ;").length === 2
  && same("1 x 1 y = 1 ;", "-1 x -1 y = -1 ;"), normal("1 x 1 y = 1 ;").join(" | "));
check("normal: different constraints differ", !same("1 x 1 y >= 1 ;", "1 x 1 y >= 2 ;"));

const cps = "* written by cps\nmin: 1 x 2 y ;\npreserved: x y ;\n@a 1 x 1 y >= 1 ;\n@b -1 x >= -1 ;\n@c 1 z >= 1 ;\n1 x 1 z >= 1 ;\n";
const cake = "min: 1 x 2 y ;\npreserved: y x ;\n@b 1 x <= 1 ;\n@a 1 y 1 x >= 1 ;\n@d 1 w >= 1 ;\n1 z 1 x >= 1 ;\n@c 1 z >= 2 ;\n";
const result = compareOpb(cps, cake);
const status = Object.fromEntries(result.rows.map((r) => [r.label ?? "unlabelled", r.status]));
check("compare: rows paired by label", status.a === "same" && status.b === "same" && status.c === "differs" && status.d === "only-right",
  JSON.stringify(status));
check("compare: unlabelled rows paired by normal form", status.unlabelled === "same");
check("compare: counts", JSON.stringify(result.counts) === JSON.stringify({ same: 3, differs: 1, "only-left": 0, "only-right": 1 }),
  JSON.stringify(result.counts));
check("compare: objective", result.objective.status === "same");
check("compare: preserved as a set", result.preserved.status === "same");
check("compare: no objective on one side", compareOpb("min: 1 x ;\n", "1 x >= 1 ;\n").objective.status === "only-left");
const unreadable = compareOpb("1 x >= ;\n", "@a 1 x >= 1 ;\n").unreadable;
check("compare: unreadable statements reported", unreadable.left.length === 1 && unreadable.right.length === 0, JSON.stringify(unreadable));

/** cps's and CakePB-CP's encodings of `scp` (a path), compared, or null where either could not encode it. */
function encodeBoth(scp, dir) {
  const stem = join(dir, "m");
  try {
    execFileSync(process.env.CPS, [scp, "--proof", stem], { stdio: "ignore", timeout: 30000 });
    const cake = execFileSync(process.env.CAKE_PB_CP, [scp], {
      env: { CML_HEAP_SIZE: "256", CML_STACK_SIZE: "64" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return compareOpb(readFileSync(`${stem}.opb`, "utf8"), cake);
  } catch {
    return null;
  }
}
const differences = (r) => r.counts.differs + r.counts["only-left"] + r.counts["only-right"];

if (process.env.CPS && process.env.CAKE_PB_CP) {
  const dir = mkdtempSync(join(tmpdir(), "compare-check-"));
  try {
    for (const name of readdirSync(join(web, "pkg/models")).filter((n) => n.endsWith(".scp")).sort()) {
      const r = encodeBoth(join(web, "pkg/models", name), dir);
      const regular = readFileSync(join(web, "pkg/models", name), "utf8").includes(" regular ");
      check(`examples: ${name} ${regular ? "differs (regular)" : "matches CakePB-CP"}`,
        r !== null && (regular ? differences(r) > 0 : differences(r) === 0), r && JSON.stringify(r.counts));
    }
    if (process.env.GCS_SCP_CASES) {
      const cases = readdirSync(process.env.GCS_SCP_CASES).filter((n) => n.endsWith(".scp")).sort();
      let compared = 0;
      for (const name of cases) {
        const r = encodeBoth(join(process.env.GCS_SCP_CASES, name), dir);
        if (!r) continue;
        compared += 1;
        const unread = r.unreadable.left.length + r.unreadable.right.length;
        if (unread) check(`gcs: ${name} read in full`, false, `${unread} unreadable`);
        else if (differences(r)) console.log(`note ${name}: ${JSON.stringify(r.counts)}`);
      }
      console.log(`gcs: compared ${compared} of ${cases.length} cases (the others: not encoded by both)`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  console.log("skip examples: set CPS and CAKE_PB_CP");
}

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);

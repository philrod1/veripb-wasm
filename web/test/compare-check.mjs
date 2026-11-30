// Checks the Certify tab's comparisons: web/compare/opb.js (two OPB
// encodings) and web/compare/pbp.js (a proof and its elaboration), on
// hand-written cases; and, if $CPS and $CAKE_PB_CP name a native cps and
// cake_pb_cp, the examples in web/pkg/models encoded by both. Those whose
// constraints CakePB-CP encodes as cps does must match; nonogram_row
// (regular, not yet) must not. With $VERIPB too (a native veripb), cps's
// proofs are elaborated against CakePB-CP's encodings: the steps must line
// up, every pol and del naming the same constraints, and for nonogram_row
// the kernel proof must stop short. With
// $GCS_SCP_CASES (a directory of .scp files) it also reports how every case
// there compares, failing only on statements it cannot read.
//
// Usage: [CPS=<cps> CAKE_PB_CP=<cake_pb_cp> [VERIPB=<veripb>] [GCS_SCP_CASES=<dir>]] node web/test/compare-check.mjs
// Exit status 1 on any failure.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareOpb, normalise, parseOpb } from "../compare/opb.js";
import { compareProofs, parseProof } from "../compare/pbp.js";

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

// Proofs: steps, subproofs, rules.
const proof = "pseudo-Boolean proof version 3.0\n* a comment\n% another\n@pl1 rup 1 x 1 y >= 1 ;\n@r red -1 x >= 0 : x -> 0 ;\n"
  + "pol @pl1 @r + s ;\ndel id @pl1 ;\nsolx x ~y ;\noutput NONE ;\nconclusion UNSAT : -1 ;\nend pseudo-Boolean proof ;\n";
const kernel = "pseudo-Boolean proof version 3.0\nf 4;\nrup 1 y 1 x >= 1 : 3 4;\nred 1 ~x >= 1 : x -> 0 : subproof\n\tproofgoal 1\n"
  + "\t\trup >= 1 : 6 5;\n\tqed : 7;\nqed;\npol 5 9 + s;\ndeld 5;\nsolx x ~y z ;\noutput NONE ;\nconclusion UNSAT : 9;\nend pseudo-Boolean proof;\n";
const steps = parseProof(kernel);
check("proofs: steps, without the header, f, comments or qed", steps.map((s) => s.rule).join() === "rup,red,pol,del,solx,output,conclusion,end",
  steps.map((s) => s.rule).join());
check("proofs: a subproof belongs to its step", steps[1].body.length === 4 && steps[1].line === 4, JSON.stringify(steps[1]));
const lined = compareProofs(proof, kernel);
check("proofs: kernel IDs (f 4; a red with a subproof takes 3, with a proofgoal)", steps.map((s) => s.id).join() === "5,9,10,,11,,,",
  steps.map((s) => s.id).join());
check("proofs: the steps line up", JSON.stringify(lined.counts) === JSON.stringify({ same: 6, rewritten: 0, differs: 0, paired: 2, "only-left": 0, "only-right": 0 }),
  JSON.stringify(lined.counts));
check("proofs: paired with their lines", lined.rows[1].left.line === 5 && lined.rows[1].right.line === 4 && lined.rows[1].status === "same");
const changed = compareProofs(proof.replace("1 x 1 y >= 1", "1 x 1 y >= 2"), kernel);
check("proofs: a different constraint differs", changed.rows[0].status === "differs", changed.rows[0].status);
const extra = compareProofs(proof.replace("pol @pl1", "rup 1 z >= 1 ;\nrup 1 w >= 1 ;\npol @pl1"), kernel);
check("proofs: extra steps on one side are skipped", extra.counts["only-left"] === 2 && extra.counts.differs === 0 && extra.rows.at(-1).status === "same",
  JSON.stringify(extra.counts));
const rewritten = compareProofs(proof, kernel.replace("rup 1 y 1 x >= 1 : 3 4;", "red 1 y 1 x >= 1 : z -> 1 ;"));
check("proofs: the same constraint by another rule is rewritten", rewritten.rows[0].status === "rewritten" && rewritten.rows[0].rule === "rup → red",
  JSON.stringify(rewritten.rows[0]));
// With the encoding: labels as IDs (an = takes two).
const encoding = "@c1 1 x >= 1 ;\n@c2 1 y = 1 ;\n@c3 1 z >= 0 ;\n";
const named = compareProofs(proof, kernel, { formula: encoding });
check("proofs: pol and del compared by the constraints they name", named.counts.same === 8 && named.counts.paired === 0, JSON.stringify(named.counts));
check("proofs: cps's labels shown as IDs", named.rows[2].left.compared === "pol 5 9 + s", named.rows[2].left.compared);
const misnamed = compareProofs(proof, kernel.replace("pol 5 9", "pol 5 6"), { formula: encoding });
check("proofs: a pol naming other constraints differs", misnamed.rows[2].status === "differs", JSON.stringify(misnamed.rows[2]));
const fromEncoding = compareProofs(proof.replace("pol @pl1 @r", "pol @pl1 @c3"), kernel.replace("pol 5 9", "pol 5 4"), { formula: encoding });
check("proofs: an encoding label is its ID there", fromEncoding.rows[2].status === "same", JSON.stringify(fromEncoding.rows[2]));
const unknown = compareProofs(proof.replace("pol @pl1 @r", "pol @pl1 @nowhere"), kernel, { formula: encoding });
check("proofs: an unknown label differs", unknown.rows[2].status === "differs" && unknown.rows[2].left.compared === "pol 5 @nowhere? + s",
  unknown.rows[2].left.compared);
const reused = compareProofs(proof.replace("del id @pl1 ;", "@pl1 rup 1 z >= 1 ;\ndel id @pl1 ;"),
  kernel.replace("deld 5;", "rup 1 z >= 1 : 1;\ndeld 11;").replace("conclusion UNSAT : 9", "conclusion UNSAT : 13"), { formula: encoding });
check("proofs: a reused label names its latest step", reused.counts.differs === 0 && reused.counts.same === 9, JSON.stringify(reused.counts));
const short = compareProofs(proof, kernel.split("pol 5")[0]);
check("proofs: a kernel proof that stops short", short.counts["only-left"] === 6 && short.counts.same === 2, JSON.stringify(short.counts));

/**
 * cps's and CakePB-CP's encodings of `scp` (a path), compared, and with
 * $VERIPB cps's proof and its elaboration, compared: {opb, pbp} (pbp null
 * where VeriPB was not run or wrote no kernel proof), or null where either
 * could not encode it.
 */
function encodeBoth(scp, dir, elaborate = false) {
  const stem = join(dir, "m");
  let cake;
  try {
    execFileSync(process.env.CPS, [scp, "--proof", stem], { stdio: "ignore", timeout: 30000 });
    cake = execFileSync(process.env.CAKE_PB_CP, [scp], {
      env: { CML_HEAP_SIZE: "256", CML_STACK_SIZE: "64" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  const opb = compareOpb(readFileSync(`${stem}.opb`, "utf8"), cake);
  let pbp = null;
  if (elaborate && process.env.VERIPB) {
    writeFileSync(`${stem}.cake.opb`, cake);
    rmSync(`${stem}.core.pbp`, { force: true });
    try {
      execFileSync(process.env.VERIPB, ["--force-checked-deletion", `${stem}.cake.opb`, `${stem}.pbp`, "--elaborate", `${stem}.core.pbp`],
        { stdio: "ignore", timeout: 300000 });
    } catch {
      // A failed check still leaves the kernel proof written so far.
    }
    try {
      pbp = compareProofs(readFileSync(`${stem}.pbp`, "utf8"), readFileSync(`${stem}.core.pbp`, "utf8"), { formula: cake });
    } catch {
      pbp = null;
    }
  }
  return { opb, pbp };
}
const differences = (r) => r.counts.differs + r.counts["only-left"] + r.counts["only-right"];

if (process.env.CPS && process.env.CAKE_PB_CP) {
  const dir = mkdtempSync(join(tmpdir(), "compare-check-"));
  try {
    for (const name of readdirSync(join(web, "pkg/models")).filter((n) => n.endsWith(".scp")).sort()) {
      const r = encodeBoth(join(web, "pkg/models", name), dir, true);
      const regular = readFileSync(join(web, "pkg/models", name), "utf8").includes(" regular ");
      check(`examples: ${name} ${regular ? "differs (regular)" : "matches CakePB-CP"}`,
        r !== null && (regular ? differences(r.opb) > 0 : differences(r.opb) === 0), r && JSON.stringify(r.opb.counts));
      if (!process.env.VERIPB || !r) continue;
      const p = r.pbp;
      const stopsShort = p && p.counts["only-left"] > 0 && p.rows.at(-1).status === "only-left" && p.counts["only-right"] === 0 && p.counts.differs === 0;
      check(`examples: ${name} ${regular ? "kernel proof stops short (regular)" : "proof steps line up"}`,
        p !== null && (regular ? stopsShort : differences(p) === 0 && p.counts.paired === 0 && p.counts.same > 0), p && JSON.stringify(p.counts));
    }
    if (process.env.GCS_SCP_CASES) {
      const cases = readdirSync(process.env.GCS_SCP_CASES).filter((n) => n.endsWith(".scp")).sort();
      let compared = 0;
      for (const name of cases) {
        const e = encodeBoth(join(process.env.GCS_SCP_CASES, name), dir);
        if (!e) continue;
        const r = e.opb;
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

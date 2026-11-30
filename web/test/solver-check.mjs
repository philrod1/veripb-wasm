// Checks the Solver tab's solver: pkg/cps.wasm, run by host.js's runCommand
// as solver-worker.js runs it, on each of pkg/models/*.scp. Its output must
// match a native cps (if $CPS names one) and the OPB and proof it writes must
// verify with pkg/veripb.wasm. A broken model must fail with cps's error and
// write no files, reporting each problem. `cps --check --json` must find no
// problems in the examples and every problem, with its place, in broken
// models. `cps --constraints --json` must list the constraint kinds. A run
// with a watched file stops once the file passes its limit.
//
// Usage: [CPS=<native cps>] node web/test/solver-check.mjs
// Exit status 1 on any failure.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRoot, readFile, runCommand, writeFile } from "../host.js";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const cps = await WebAssembly.compile(readFileSync(join(web, "pkg/cps.wasm")));
const veripb = await WebAssembly.compile(readFileSync(join(web, "pkg/veripb.wasm")));

/** Runs `module` with `args` on `root`: `{exit, out, err}` (lines). */
function run(module, args, root, watch = null) {
  const out = [];
  const err = [];
  const exit = runCommand(module, args, root, { onStdout: (l) => out.push(l), onStderr: (l) => err.push(l), watch });
  return { exit, out, err };
}

const models = readdirSync(join(web, "pkg/models")).filter((n) => n.endsWith(".scp"));
check("example models", models.length > 0, models.join(", "));
for (const name of models) {
  const stem = name.replace(/\.scp$/, "");
  const text = readFileSync(join(web, "pkg/models", name));
  const root = createRoot();
  writeFile(root, name, text);
  const solve = run(cps, ["cps", `/${name}`, "--proof", `/${stem}`], root);
  check(`${name}: cps exits 0`, solve.exit === 0, solve.err.join(" | "));
  if (process.env.CPS) {
    const dir = mkdtempSync(join(tmpdir(), "solver-check-"));
    try {
      writeFileSync(join(dir, name), text);
      const native = execFileSync(process.env.CPS, [name, "--proof", stem], { cwd: dir, encoding: "utf8" });
      check(`${name}: output matches native cps`, native === solve.out.map((l) => `${l}\n`).join(""));
      for (const ext of ["opb", "pbp"]) {
        const ours = readFile(root, `${stem}.${ext}`);
        check(`${name}: .${ext} matches native cps`, ours && Buffer.from(ours).equals(readFileSync(join(dir, `${stem}.${ext}`))));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const opb = readFile(root, `${stem}.opb`);
  const pbp = readFile(root, `${stem}.pbp`);
  check(`${name}: wrote .opb and .pbp`, !!opb && !!pbp);
  if (!opb || !pbp) continue;
  const verify = run(veripb, ["veripb", `/${stem}.opb`, `/${stem}.pbp`], root);
  const status = verify.out.find((l) => l.startsWith("s ")) ?? "";
  // A proof with unchecked steps (cp-solver's `Justification::Unchecked`,
  // written as `a`) verifies "UNDER ASSERTIONS": a warning, not a failure.
  check(`${name}: veripb verifies the proof`, verify.exit === 0 && /^s (VERIFIED|UNDER ASSERTIONS) /.test(status),
    `exit ${verify.exit}, ${status || verify.err.slice(-1)[0] || "no status"}`);
  if (status.startsWith("s UNDER ASSERTIONS")) console.log(`warn ${name}: the proof has unchecked assertions`);
}

const broken = createRoot();
writeFile(broken, "broken.scp", "( (version 1) (variables (x 0 1))");
const bad = run(cps, ["cps", "/broken.scp", "--proof", "/broken"], broken);
check("broken model: cps exits 1", bad.exit === 1, `exit ${bad.exit}`);
check("broken model: cps's problem on stderr", bad.err.some((l) => l.startsWith("/broken.scp:1:1: error: ")), bad.err.join(" | "));
check("broken model: no files written", !readFile(broken, "broken.opb") && !readFile(broken, "broken.pbp"));

// `cps --check --json` (the Solver tab's diagnostics, check-worker.js): every
// error in the model, with where it is.
const checkModel = (text) => {
  const root = createRoot();
  writeFile(root, "model.scp", text);
  const result = run(cps, ["cps", "--check", "--json", "/model.scp"], root);
  return result.exit <= 1 ? JSON.parse(result.out.join("\n")) : null;
};
for (const name of models) {
  const errors = checkModel(readFileSync(join(web, "pkg/models", name), "utf8"));
  check(`check: ${name} has no problems`, Array.isArray(errors) && errors.length === 0, JSON.stringify(errors));
}
const two = checkModel("( (version 1)\n  (variables (x 0 1) (x 0 2))\n  (constraints (c frob x))\n  (prob_type enumerate) )");
check("check: every error, in order", two?.length === 2 && two[0].kind === "malformed" && two[1].kind === "unsupported", JSON.stringify(two));
check("check: with its line and column", two?.[0].start.line === 2 && two[0].start.column === 23 && two[1].start.line === 3, JSON.stringify(two?.map((e) => e.start)));
const solveTwo = createRoot();
writeFile(solveTwo, "two.scp", "( (version 1)\n  (variables (x 0 1) (x 0 2))\n  (constraints (c frob x))\n  (prob_type enumerate) )");
const solvedTwo = run(cps, ["cps", "/two.scp"], solveTwo);
check("solving reports every problem too", solvedTwo.exit === 1 && solvedTwo.err.join("\n") === "/two.scp:2:23: error: duplicate variable 'x'\n/two.scp:3:19: unsupported: unsupported constraint 'frob'", solvedTwo.err.join(" | "));
const unclosed = checkModel("( (version 1)\n  (variables (x 0 1)\n");
check("check: a syntax error", unclosed?.length === 1 && unclosed[0].kind === "syntax" && unclosed[0].message.includes("unclosed"), JSON.stringify(unclosed));

// `cps --constraints --json` (the editor's kind completion and signatures).
const listed = run(cps, ["cps", "--constraints", "--json"], createRoot());
const kinds = listed.exit === 0 ? JSON.parse(listed.out.join("\n")) : [];
check("constraints: listed", kinds.length > 0 && kinds.some((k) => k.keyword === "all_different"), kinds.map((k) => k.keyword).join(" "));
check("constraints: each with arguments, summary and example", kinds.every((k) => Array.isArray(k.arguments) && k.summary && typeof k.example === "string"));

// An optimisation problem: each better solution, then OPTIMUM and the best
// value (the Solver tab's answer line), with a proof veripb accepts.
const optimise = createRoot();
writeFile(optimise, "opt.scp", "( (version 1)\n  (variables (x 0 3) (y 0 3) (z 0 3) (m 0 3))\n"
  + "  (constraints (d all_different (x y z)) (mx array_max (x y z) m))\n  (prob_type (minimize m)) )\n");
const optimised = run(cps, ["cps", "/opt.scp", "--proof", "/opt"], optimise);
check("optimisation: OPTIMUM 2", optimised.exit === 0 && optimised.out.at(-1) === "OPTIMUM 2", `exit ${optimised.exit}, ${optimised.out.join(" | ")} ${optimised.err.join(" | ")}`);
const optimumProof = run(veripb, ["veripb", "/opt.opb", "/opt.pbp"], optimise);
const optimumStatus = optimumProof.out.find((l) => l.startsWith("s ")) ?? "";
check("optimisation: veripb verifies the proof", optimumProof.exit === 0 && optimumStatus.startsWith("s VERIFIED"),
  `exit ${optimumProof.exit}, ${optimumStatus || optimumProof.err.slice(-1)[0] || "no status"}`);

// runCommand's watch (Certify's elaboration, certify-worker.js): a file that
// grows past its limit stops the run with exit code -2 and is emptied.
const elaborate = (limit) => {
  const result = run(veripb, ["veripb", "--force-checked-deletion", "/opt.opb", "/opt.pbp", "--elaborate", "/opt.core.pbp"],
    optimise, { path: "opt.core.pbp", limit });
  return { ...result, core: readFile(optimise, "opt.core.pbp") };
};
const whole = elaborate(1 << 30);
check("watch: elaborates within the limit", whole.exit === 0 && whole.core?.byteLength > 1000, `exit ${whole.exit}`);
const cut = elaborate(1000);
check("watch: stops past the limit", cut.exit === -2 && cut.core?.byteLength === 0, `exit ${cut.exit}, ${cut.core?.byteLength} bytes`);

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);

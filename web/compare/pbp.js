// Compares a proof with its elaboration, step by step: the Certify tab's
// comparison of cps's <stem>.pbp with the kernel proof <stem>.core.pbp
// (VeriPB's elaboration of it, against CakePB-CP's encoding).
//
// Each side is read as steps: one per statement, with any subproof (a line
// ending `: subproof` or `begin`, through its `qed` or `end`) part of the
// step that opens it. Not steps: the header, `f N ;`, blank lines and
// comments (`*`, `%`). A step's rule is its first word after any `@label`;
// `del`, `delc`, `deld` and `delr` are all `del`.
//
// The steps are paired in order by rule, skipping steps on one side where
// that brings the rules back in line; a step that derives the same
// constraint by another rule (red as rup, say) is paired as rewritten. A
// pair is compared where the step says what it derives or claims:
//   rup, red, a, ia, pbc, e: the constraint, in normal form (compare/opb.js);
//   sol, soli, solx: the literals (cps's must all be among the kernel's,
//     which lists the whole assignment);
//   output, conclusion, end: the text without hints (after ` : `);
//   pol, del: the constraints they name, given the kernel proof's encoding.
//
// Naming constraints: cps's proof names them by label, the kernel proof by
// ID. The encoding's constraints have IDs 1 to N in order (an `=` takes
// two); then each constraint the kernel proof derives takes the next ID:
// rup, pol, a, ia, pbc, dom, solx and soli take one; a red or dom with a
// subproof takes one for its negation as the subproof opens, one for each
// proofgoal's, and its own as the subproof closes. A cps label names the
// constraint derived by the kernel proof's step paired with the step
// carrying it (the latest such step, as labels are reused), or else the
// encoding's constraint with that label. A pol's terms must then be the
// kernel's, a del's set of IDs the kernel's.

import { parseOpb, normalise } from "./opb.js";

const SKIP = 64;       // the most steps skipped on one side to bring the rules back in line
const SKIP_EXACT = 8;  // the most skipped to reach an identical step instead of a differing one
const AHEAD = 3;       // how many steps' rules must agree after a skip

const OPENS = /(:\s*subproof|\bbegin)\s*;?\s*$/;
const CONSTRAINT_RULES = new Set(["rup", "red", "a", "ia", "pbc", "e"]);
const SOLUTION_RULES = new Set(["sol", "soli", "solx"]);
const TEXT_RULES = new Set(["output", "conclusion", "end"]);
const REFERENCE_RULES = new Set(["pol", "del"]);
// Rules that derive a constraint, taking an ID (red and dom with a subproof aside).
const DERIVES = new Set(["rup", "pol", "red", "a", "ia", "pbc", "dom", "solx", "soli"]);

/** A line's rule: its first word after any `@label`, `del*` as `del`. */
function ruleOf(text) {
  const words = text.split(/\s+/);
  const word = (words[0].startsWith("@") ? words[1] ?? "" : words[0]).replace(/;$/, "");
  return /^del[cdr]?$/.test(word) ? "del" : word;
}

/**
 * A proof's steps: [{line, text, rule, label, id, body}], line 1-based;
 * text the step's first line, trimmed; label its `@label` (without the @)
 * or null; id the ID of the constraint it derives, or null (counted from
 * `formula`, the encoding's number of constraints, or from `f N ;`); body
 * the lines of its subproofs, as [{line, text, depth}] (depth: how many
 * subproofs the line is inside, a closing qed or end counted outside its own).
 */
export function parseProof(text, formula = 0) {
  const steps = [];
  let next = formula;
  let open = null;
  // The subproofs open: {step} for a red or dom (its ID taken as it closes), {} for a proofgoal.
  const frames = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith("*") || t.startsWith("%")) continue;
    if (!open && t.startsWith("pseudo-Boolean proof")) continue;
    const rule = ruleOf(t);
    if (!open && rule === "f") {
      next = Number(t.match(/^f\s+(\d+)/)?.[1] ?? next);
      continue;
    }
    const closes = rule === "qed" || (rule === "end" && !t.startsWith("end pseudo-Boolean"));
    let step = null;
    if (open) {
      open.body.push({ line: i + 1, text: t, depth: closes ? frames.length - 1 : frames.length });
    } else {
      step = { line: i + 1, text: t, rule, label: t.match(/^@(\S+)/)?.[1] ?? null, id: null, body: [] };
      steps.push(step);
    }
    if (OPENS.test(t)) {
      next += 1;  // the negation, for the subproof
      frames.push({ step });
      open ??= step;
    } else if (rule === "proofgoal") {
      next += 1;  // the goal's negation
      frames.push({});
    } else if (closes) {
      const frame = frames.pop();
      if (!frame || !("step" in frame)) continue;
      next += 1;  // the constraint the subproof proves
      if (frame?.step) frame.step.id = next;
      if (!frames.length) open = null;
    } else if (DERIVES.has(rule)) {
      next += 1;
      if (step) step.id = next;
    }
  }
  return steps;
}

/** The encoding's IDs by label: label (without the @) -> ID. */
function formulaIds(opbText) {
  const ids = new Map();
  let id = 0;
  for (const c of parseOpb(opbText).constraints) {
    id += c.op === "=" ? 2 : 1;
    if (c.label !== null) ids.set(c.label, c.op === "=" ? id - 1 : id);
  }
  return { ids, count: id };
}

/** A step's constraint in normal form, or null when it has none or it is unreadable. */
function constraintOf(step) {
  const after = step.text.replace(/^@\S+\s+/, "").replace(/^\S+\s*/, "");
  const statement = after.split(/\s:\s|;/)[0].trim();
  const parsed = parseOpb(`${statement} ;`).constraints[0];
  return parsed ? normalise(parsed).join(" ∧ ") : null;
}

/** What a step derives or claims, comparable across the two sides, or undefined if nothing is. */
function claim(step) {
  if (!("claim" in step)) step.claim = claimOf(step);
  return step.claim;
}
function claimOf(step) {
  if (CONSTRAINT_RULES.has(step.rule)) return constraintOf(step);
  if (SOLUTION_RULES.has(step.rule)) {
    return new Set(step.text.replace(/^@\S+\s+/, "").split(/\s+/).slice(1).map((w) => w.replace(/;$/, "")).filter(Boolean));
  }
  if (TEXT_RULES.has(step.rule)) {
    return step.text.split(/\s:\s/)[0].replace(/\s*;$/, "").replace(/\s+/g, " ");
  }
  return undefined;
}

/** "same", "differs" or "paired" (not compared) for two steps with the same rule. */
function compareStep(a, b) {
  const x = claim(a);
  const y = claim(b);
  if (x === undefined) return "paired";
  if (x instanceof Set) return [...x].every((literal) => y.has(literal)) ? "same" : "differs";
  return x !== null && x === y ? "same" : "differs";
}
const sameStep = (a, b) => a.rule === b.rule && compareStep(a, b) === "same";

/** A pol's or del's operands: the words after the rule (and del's `id`), without the `;`. */
function operands(step) {
  const words = step.text.replace(/^@\S+\s+/, "").replace(/\s*;\s*$/, "").split(/\s+/).slice(1);
  return step.rule === "del" && words[0] === "id" ? words.slice(1) : words;
}

/**
 * Pairs the steps of two proofs: [[left step|null, right step|null, status]],
 * status as compareProofs's, "paired" where the claim was not compared.
 */
function pairSteps(L, R) {
  const pairs = [];
  // The rules agree for AHEAD steps from L[i] and R[j] (or to the end of both).
  const agree = (i, j) => {
    for (let k = 0; k < AHEAD; k++) {
      if (i + k >= L.length || j + k >= R.length) return i + k >= L.length && j + k >= R.length;
      if (L[i + k].rule !== R[j + k].rule) return false;
    }
    return true;
  };
  // The fewest steps to skip on one side for the rules to agree again (and,
  // if exact, for the next pair to be the same): {left, right} counts, or null.
  const resync = (i, j, exact) => {
    for (let k = 1; k <= (exact ? SKIP_EXACT : SKIP); k++) {
      for (const [di, dj] of [[0, k], [k, 0]]) {
        const a = L[i + di];
        const b = R[j + dj];
        if (a && b && agree(i + di, j + dj) && (!exact || sameStep(a, b))) return { left: di, right: dj };
      }
    }
    return null;
  };
  let i = 0;
  let j = 0;
  while (i < L.length && j < R.length) {
    let skip = null;
    if (L[i].rule === R[j].rule) {
      const status = compareStep(L[i], R[j]);
      // A differing constraint may be a step missing on one side: skip to an
      // exact match close by, if there is one.
      if (status === "differs") skip = resync(i, j, true);
      if (!skip) {
        pairs.push([L[i++], R[j++], status]);
        continue;
      }
    } else if (CONSTRAINT_RULES.has(L[i].rule) && CONSTRAINT_RULES.has(R[j].rule) && claim(L[i]) !== null && claim(L[i]) === claim(R[j])) {
      // The same constraint by another rule (VeriPB rewrote the step).
      pairs.push([L[i++], R[j++], "rewritten"]);
      continue;
    } else {
      skip = resync(i, j, false);
      // No skip brings the rules back in line: the steps differ.
      if (!skip) {
        pairs.push([L[i++], R[j++], "differs"]);
        continue;
      }
    }
    for (let k = 0; k < skip.left; k++) pairs.push([L[i++], null, "only-left"]);
    for (let k = 0; k < skip.right; k++) pairs.push([null, R[j++], "only-right"]);
  }
  while (i < L.length) pairs.push([L[i++], null, "only-left"]);
  while (j < R.length) pairs.push([null, R[j++], "only-right"]);
  return pairs;
}

/**
 * Compares proof texts `left` (cps's) and `right` (the kernel proof):
 * `{rows, counts}`. With `formula`, the encoding the kernel proof was
 * elaborated against (CakePB-CP's, as OPB text), pol and del steps are
 * compared by the constraints they name; without it they are paired by
 * rule only.
 *   rows: [{rule, status, left, right}] in proof order (rule "a → b" where
 *     the rules differ); status "same", "rewritten" (the same constraint by
 *     another rule), "differs", "paired" (same rule, not compared),
 *     "only-left" or "only-right"; left/right: {line, text, body, compared}
 *     or null, compared what was compared, as text (a constraint in normal
 *     form, the literals, the text without hints, a pol or del with IDs for
 *     labels), or null.
 *   counts: each status's count.
 */
export function compareProofs(leftText, rightText, { formula = null } = {}) {
  const encoding = formula === null ? null : formulaIds(formula);
  const L = parseProof(leftText);
  const R = parseProof(rightText, encoding?.count ?? 0);
  const rows = [];
  const counts = { same: 0, rewritten: 0, differs: 0, paired: 0, "only-left": 0, "only-right": 0 };
  // cps's labels: label -> the kernel's ID for it (null: no kernel step derives it).
  const bound = new Map();
  const idOf = (word) => {
    if (!word.startsWith("@")) return word;
    const label = word.slice(1);
    const id = bound.has(label) ? bound.get(label) : encoding.ids.get(label);
    return id == null ? `${word}?` : String(id);
  };
  const view = (step, compared) => {
    if (!step) return null;
    const c = compared ?? claim(step);
    const text = c === undefined || c === null ? null : c instanceof Set ? [...c].sort().join(" ") : c;
    return { line: step.line, text: step.text, body: step.body, compared: text };
  };
  for (let [a, b, status] of pairSteps(L, R)) {
    let compared = [];
    if (status === "paired" && encoding && REFERENCE_RULES.has(a.rule)) {
      // The constraints named: cps's labels as the kernel's IDs.
      const mine = operands(a).map(idOf);
      const theirs = operands(b);
      const same = a.rule === "del"
        ? [...new Set(mine)].sort().join(" ") === [...new Set(theirs)].sort().join(" ")
        : mine.join(" ") === theirs.join(" ");
      status = same ? "same" : "differs";
      compared = [`${a.rule} ${mine.join(" ")}`, `${b.rule} ${theirs.join(" ")}`];
    }
    if (a?.label) bound.set(a.label, b?.id ?? null);
    rows.push({
      rule: a && b && a.rule !== b.rule ? `${a.rule} → ${b.rule}` : (a ?? b).rule,
      status, left: view(a, compared[0]), right: view(b, compared[1]),
    });
    counts[status] += 1;
  }
  return { rows, counts };
}

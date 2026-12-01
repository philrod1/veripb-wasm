// Compares two OPB encodings of the same model, constraint by constraint:
// the Certify tab's comparison of cps's <stem>.opb with CakePB-CP's
// <stem>.cake.opb. It stands in for OPBDiff until that is ready, behind the
// same shape: two OPB texts in, compareOpb's result out.
//
// Constraints are paired by label (`@label`); unlabelled ones by their
// normal form. Two constraints are the same when their normal forms are:
// only `>=` (a `<=` negated, an `=` as both directions), no negative
// coefficients (a·ℓ with a < 0 written |a|·¬ℓ, the degree raised by |a|),
// one term per variable, no zero terms, coefficients saturated at the
// degree and divided by their common divisor (the degree rounded up) until
// neither changes them, terms sorted by variable. The objective is compared
// in the same form, with its constant; `preserved:` as a set of variables.

/** One statement's terms: [[coefficient (BigInt), literal], ...]. */
function terms(tokens, what) {
  if (tokens.length % 2 !== 0) throw new Error(`${what}: a coefficient without a literal`);
  const out = [];
  for (let i = 0; i < tokens.length; i += 2) {
    if (!/^[+-]?\d+$/.test(tokens[i])) throw new Error(`${what}: '${tokens[i]}' is not a coefficient`);
    out.push([BigInt(tokens[i]), tokens[i + 1]]);
  }
  return out;
}

/**
 * The statements of an OPB text: `{objective, preserved, constraints,
 * unreadable}`. objective: `{raw, kind, terms}` or null; preserved: `{raw,
 * vars}` or null; constraints: `[{label, raw, op, terms, degree}]` (label
 * without its `@`, or null); unreadable: `[{raw, error}]`.
 */
export function parseOpb(text) {
  const result = { objective: null, preserved: null, constraints: [], unreadable: [] };
  const body = text.split("\n").filter((line) => !line.trimStart().startsWith("*")).join("\n");
  for (const statement of body.split(";")) {
    const raw = statement.trim().replace(/\s+/g, " ");
    if (!raw) continue;
    const tokens = raw.split(" ");
    try {
      if (tokens[0] === "min:" || tokens[0] === "max:") {
        result.objective = { raw: `${raw} ;`, kind: tokens[0].slice(0, 3), terms: terms(tokens.slice(1), "the objective") };
      } else if (tokens[0] === "preserved:") {
        result.preserved = { raw: `${raw} ;`, vars: tokens.slice(1) };
      } else {
        const label = tokens[0].startsWith("@") ? tokens.shift().slice(1) : null;
        const at = tokens.findIndex((t) => t === ">=" || t === "<=" || t === "=");
        if (at < 0 || at !== tokens.length - 2) throw new Error("no '>= degree', '<= degree' or '= degree' at the end");
        if (!/^[+-]?\d+$/.test(tokens[at + 1])) throw new Error(`'${tokens[at + 1]}' is not a degree`);
        result.constraints.push({
          label, raw: `${raw} ;`, op: tokens[at], terms: terms(tokens.slice(0, at), "a constraint"), degree: BigInt(tokens[at + 1]),
        });
      }
    } catch (e) {
      result.unreadable.push({ raw: `${raw} ;`, error: e.message });
    }
  }
  return result;
}

const variable = (literal) => (literal.startsWith("~") ? literal.slice(1) : literal);
const abs = (n) => (n < 0n ? -n : n);
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Σ terms as one coefficient per variable plus a constant. */
function linear(termList) {
  const coefficients = new Map();
  let constant = 0n;
  for (const [a, literal] of termList) {
    const name = variable(literal);
    if (literal.startsWith("~")) {
      // a·¬x = a − a·x
      constant += a;
      coefficients.set(name, (coefficients.get(name) ?? 0n) - a);
    } else {
      coefficients.set(name, (coefficients.get(name) ?? 0n) + a);
    }
  }
  return { coefficients, constant };
}

/** `Σ termList ≥ degree` in normal form, as text. */
function normalGe(termList, degree) {
  const { coefficients, constant } = linear(termList);
  let d = degree - constant;
  const out = [];
  for (const [name, a] of [...coefficients].sort(([x], [y]) => byName(x, y))) {
    if (a === 0n) continue;
    // a·x with a < 0 is |a|·¬x − |a|.
    if (a < 0n) d += abs(a);
    out.push([abs(a), a < 0n ? `~${name}` : name]);
  }
  if (d <= 0n) return ">= 0 (always true)";
  // Divided by the coefficients' common divisor (the degree rounded up) and
  // saturated at the degree, until neither changes anything: each step
  // keeps the same solutions.
  for (let changed = true; changed;) {
    changed = false;
    const g = out.reduce((acc, [a]) => gcd(acc, a), 0n);
    if (g > 1n) {
      for (const t of out) t[0] /= g;
      d = (d + g - 1n) / g;
      changed = true;
    }
    for (const t of out) {
      if (t[0] > d) {
        t[0] = d;
        changed = true;
      }
    }
  }
  return `${out.map(([a, l]) => `${a} ${l}`).join(" ")} >= ${d}`;
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** A constraint's normal form: one `>=` row, or two for an `=`. */
export function normalise({ op, terms: termList, degree }) {
  const negated = () => termList.map(([a, l]) => [-a, l]);
  if (op === ">=") return [normalGe(termList, degree)];
  if (op === "<=") return [normalGe(negated(), -degree)];
  return [normalGe(termList, degree), normalGe(negated(), -degree)].sort();
}

/** An objective's normal form: its variable part and its constant. */
function normalObjective({ kind, terms: termList }) {
  const { coefficients, constant } = linear(termList);
  const part = [...coefficients].filter(([, a]) => a !== 0n).sort(([x], [y]) => byName(x, y)).map(([n, a]) => `${a} ${n}`).join(" ");
  return `${kind}: ${part}${constant ? ` (constant ${constant})` : ""}`;
}

const key = (forms) => forms.join(" ∧ ");

/**
 * Compares OPB texts `left` and `right`: `{rows, objective, preserved,
 * unreadable, counts}`.
 *   rows: [{label, status, left, right, leftNormal, rightNormal}], status
 *     "same" | "differs" | "only-left" | "only-right"; left/right: the
 *     constraints as written (arrays, as a label may recur), normals their
 *     normal forms. Labelled rows in left's order, then right's others;
 *     unlabelled rows (label null) last.
 *   objective, preserved: {status, left, right} (status "same", "differs",
 *     "only-left", "only-right" or "none").
 *   unreadable: {left, right}: statements neither could parse.
 *   counts: {same, differs, "only-left", "only-right"} over rows.
 */
export function compareOpb(leftText, rightText) {
  const left = parseOpb(leftText);
  const right = parseOpb(rightText);
  const group = (constraints) => {
    const labelled = new Map();
    const unlabelled = new Map();
    for (const c of constraints) {
      if (c.label === null) {
        const k = key(normalise(c));
        if (!unlabelled.has(k)) unlabelled.set(k, []);
        unlabelled.get(k).push(c);
      } else {
        if (!labelled.has(c.label)) labelled.set(c.label, []);
        labelled.get(c.label).push(c);
      }
    }
    return { labelled, unlabelled };
  };
  const l = group(left.constraints);
  const r = group(right.constraints);
  const rows = [];
  const row = (label, ls, rs) => {
    const leftNormal = ls.flatMap(normalise).sort();
    const rightNormal = rs.flatMap(normalise).sort();
    const status = !rs.length ? "only-left" : !ls.length ? "only-right"
      : key(leftNormal) === key(rightNormal) ? "same" : "differs";
    rows.push({ label, status, left: ls.map((c) => c.raw), right: rs.map((c) => c.raw), leftNormal, rightNormal });
  };
  for (const [label, ls] of l.labelled) row(label, ls, r.labelled.get(label) ?? []);
  for (const [label, rs] of r.labelled) if (!l.labelled.has(label)) row(label, [], rs);
  // Unlabelled: as many pairs as both have of each normal form.
  for (const [k, ls] of l.unlabelled) {
    const rs = r.unlabelled.get(k) ?? [];
    for (let i = 0; i < Math.max(ls.length, rs.length); i++) row(null, ls[i] ? [ls[i]] : [], rs[i] ? [rs[i]] : []);
  }
  for (const [k, rs] of r.unlabelled) if (!l.unlabelled.has(k)) for (const c of rs) row(null, [], [c]);

  const pair = (a, b, normal) => ({
    status: !a && !b ? "none" : !b ? "only-left" : !a ? "only-right" : normal(a) === normal(b) ? "same" : "differs",
    left: a?.raw ?? null, right: b?.raw ?? null,
    leftNormal: a ? normal(a) : null, rightNormal: b ? normal(b) : null,
  });
  const counts = { same: 0, differs: 0, "only-left": 0, "only-right": 0 };
  for (const { status } of rows) counts[status] += 1;
  return {
    rows,
    objective: pair(left.objective, right.objective, normalObjective),
    preserved: pair(left.preserved, right.preserved, (p) => [...new Set(p.vars)].sort().join(" ")),
    unreadable: { left: left.unreadable, right: right.unreadable },
    counts,
  };
}

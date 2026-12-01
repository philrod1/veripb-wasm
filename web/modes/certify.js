// Certify tab: certifies a stem's proof with CakePB-CP (modes/certification.js)
// and compares CakePB-CP's files with cps's, in compare-worker.js: the
// encodings <stem>.cake.opb and <stem>.opb constraint by constraint
// (compare/opb.js), and the kernel proof <stem>.core.pbp with <stem>.pbp step
// by step (compare/pbp.js).
//
// mount(root, host) -> instance
//   host: { setStatus(text), files() -> [{name, size}], getFile(name) -> Promise<Uint8Array|null>,
//           certification, formulaStem() -> stem|null, solvedStem() -> stem|null,
//           modelStem() -> stem|null, solving() -> stem|null,
//           solve(stem) -> Promise<{solved, status}>, stopSolve() }
//     files: the files panel's; formulaStem: the formula loaded in the Verify
//     tab; solvedStem: the Solve tab's last solve; modelStem, solving, solve,
//     stopSolve: the Solve tab's model, solve in progress, Solve (of
//     <stem>.scp, writing <stem>.opb and <stem>.pbp) and Stop.
//   instance: { open(stem), filesChanged(), note(text), focus() }
//     open(stem): show stem; filesChanged(): the files panel's list has
//     changed; note(text): show a message (files added) in the toolbar.
//
// A stem's files: <stem>.scp (the model), <stem>.opb and <stem>.pbp (cps's
// encoding and proof), <stem>.cake.opb and <stem>.core.pbp (CakePB-CP's
// encoding and the kernel proof, which Certify writes).

import { createVirtualList } from "./vlist.js";
import { bytes } from "../resources.js";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const button = (label, title) => el("button", { type: "button", textContent: label, title });
const decoder = new TextDecoder();

// The order Certify's steps run in, and how the pipeline names them.
const STEP_ORDER = ["encode", "elaborate", "check", "done"];
const STATUS_TEXT = { same: "same", differs: "differs", "only-left": "only cps", "only-right": "only CakePB-CP", none: "neither" };
const PROOF_STATUS_TEXT = { same: "same", rewritten: "rewritten", paired: "same rule", differs: "differs", "only-left": "only cps", "only-right": "only kernel" };
const PROOF_ALIKE = new Set(["same", "rewritten", "paired"]);
const PROOF_VIEW_KEY = "veripb-repl-certify-proofs";

// Each proof rule's family, which colours it (style.css: .pr-<family>, .fam-<family>).
const RULE_FAMILY = {
  rup: "rup", a: "rup", ia: "rup", pbc: "rup", e: "rup",
  red: "red", dom: "red",
  pol: "pol",
  del: "del", delc: "del", deld: "del", delr: "del",
  sol: "sol", soli: "sol", solx: "sol",
  output: "end", conclusion: "end", end: "end",
  proofgoal: "sub", qed: "sub",
};
const familyOf = (rule) => RULE_FAMILY[rule] ?? "other";
// Words that are syntax, not literals.
const PROOF_KEYWORDS = new Set([">=", "<=", "=", "+", "*", "d", "s", "w", "->", ":", "~", "id", "subproof", "begin"]);

/**
 * A proof line, highlighted: its rule (by family), literals, and constraints
 * by role: the `@label` before the rule, naming the constraint the step
 * derives, as a label; labels after it, and IDs (pol and del operands, the
 * hints after ` : ` of rup-like rules), referring to constraints already
 * derived, as IDs, so that cps's labels and the kernel proof's IDs match.
 * As a fragment; `indent`: leading spaces.
 */
function proofLine(text, indent = 0) {
  const fragment = document.createDocumentFragment();
  if (indent) fragment.append(" ".repeat(indent));
  const parts = text.split(/(\s+)/).filter(Boolean);
  const words = parts.filter((p) => !/^\s+$/.test(p)).map((w) => w.replace(/;+$/, ""));
  let rule = null;
  let afterColon = false;
  let w = -1;
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      fragment.append(part);
      continue;
    }
    w += 1;
    const [, core, semis] = part.match(/^(.*?)(;*)$/);
    const span = (className) => fragment.append(el("span", { className, textContent: core }), semis);
    if (core.startsWith("@")) span(rule === null ? "tok-label" : "tok-id");
    else if (rule === null && core) {
      rule = core;
      span(`proof-rule pr-${familyOf(rule)}`);
    } else if (core === ":") {
      afterColon = true;
      span("muted");
    } else if (/^-?\d+$/.test(core)) {
      const scalar = words[w + 1] === "*" || words[w + 1] === "d";
      const isId = rule === "pol" || RULE_FAMILY[rule] === "del" ? !scalar : afterColon && RULE_FAMILY[rule] === "rup";
      if (isId) span("tok-id");
      else fragment.append(part);
    } else if (core && !PROOF_KEYWORDS.has(core) && /^~?[A-Za-z_]/.test(core)
      && (RULE_FAMILY[rule] === "rup" || RULE_FAMILY[rule] === "red" || RULE_FAMILY[rule] === "sol" || rule === "pol")) {
      span("tok-var");
    } else fragment.append(part);
  }
  return fragment;
}

/** The stem a file belongs to, or null. */
function stemOf(name) {
  return name.match(/^(.+?)(\.cake\.opb|\.core\.pbp|\.opb|\.pbp|\.scp)$/i)?.[1] ?? null;
}

/** A proof's statistics: lines, rules (first word of each step, counted), conclusion line. */
function proofStats(lines) {
  const rules = new Map();
  let conclusion = null;
  for (const line of lines) {
    const word = line.trim().split(/\s+/, 1)[0].replace(/;$/, "");
    if (!word || word.startsWith("*") || word === "pseudo-Boolean") continue;
    if (word === "conclusion") conclusion = line.trim();
    const rule = word.startsWith("@") ? line.trim().split(/\s+/)[1]?.replace(/;$/, "") ?? word : word;
    rules.set(rule, (rules.get(rule) ?? 0) + 1);
  }
  const top = [...rules].sort((a, b) => b[1] - a[1]);
  return { rules: top, conclusion };
}

export function mount(root, host) {
  root.classList.add("certify");
  const { certification } = host;
  let stem = null;        // the stem shown
  let chosen = null;      // the stem the user picked or open() asked for
  let names = new Set();  // the files panel's names
  let filesKey = "";      // the shown stem and its files' sizes, to notice changes

  // ---- Toolbar ----
  const picker = el("select", { className: "certify-stem", title: "The stem whose files are certified and compared" });
  picker.setAttribute("aria-label", "Stem");
  const solveButton = button("Solve", "Solve the model with cps (in the Solve tab)");
  const verifyButton = button("Verify", "Check the proof against cps's encoding with VeriPB (this browser)");
  const certifyButton = button("Certify", "Check the proof with CakePB-CP, the verified checker");
  certifyButton.classList.add("primary");
  const stopButton = button("Stop", "Stop verifying and certifying");
  stopButton.hidden = true;
  const note = el("span", { className: "certify-note" });
  note.setAttribute("aria-live", "polite");
  const provenance = el("span", { className: "certify-provenance" });
  const toolbar = el("div", { className: "certify-bar" },
    el("label", { className: "certify-label", textContent: "Stem " }, picker), solveButton, verifyButton, certifyButton, stopButton, note, provenance);

  // ---- Pipeline, verification and certificate ----
  const pipeline = el("div", { className: "certify-pipeline" });
  const certificate = el("div", { className: "certify-certificate" });

  // ---- Encodings and Proofs ----
  const views = {
    encodings: el("button", { type: "button", className: "tab", textContent: "Encodings" }),
    proofs: el("button", { type: "button", className: "tab", textContent: "Proofs" }),
  };
  const viewBar = el("div", { className: "certify-views", role: "tablist" }, views.encodings, views.proofs);
  const encodings = comparisonList({
    headings: ["label", "status", "cps", "CakePB-CP"],
    statusText: { ...STATUS_TEXT, "only-right": "only CakePB-CP" },
    filterPlaceholder: "filter labels",
    cells: (row) => [row.label ?? "(unlabelled)", row.left.join(" "), row.right.join(" ")],
    search: (row) => row.label ?? "",
    differs: (row) => row.status !== "same",
    detail(row) {
      const side = (title, written, normal) => el("div", { className: "cmp-side" },
        el("h4", { textContent: title }),
        el("pre", { textContent: written.length ? written.join("\n") : "(none)" }),
        el("div", { className: "muted", textContent: "normal form" }),
        el("pre", { textContent: normal.length ? normal.join("\n") : "(none)" }));
      return [
        el("div", { className: "cmp-detail-head", textContent: `${row.label ?? "(unlabelled)"}: ${STATUS_TEXT[row.status]}` }),
        el("div", { className: "cmp-sides" },
          side(`cps: ${stem}.opb`, row.left, row.leftNormal),
          side(`CakePB-CP: ${stem}.cake.opb`, row.right, row.rightNormal))];
    },
  });
  const encodingsPanel = el("div", { className: "certify-panel certify-encodings" }, ...encodings.parts);

  // Shown with each step or not: the lines of its subproofs (on their own
  // rows, the other side blank where it has none); rows tinted by rule.
  const proofView = { subproofs: false, tint: true };
  try {
    Object.assign(proofView, JSON.parse(localStorage.getItem(PROOF_VIEW_KEY) ?? "{}"));
  } catch {
    // No storage: the defaults.
  }
  const checkbox = (key, label, title) => {
    const box = el("input", { type: "checkbox", checked: proofView[key] });
    box.addEventListener("change", () => {
      proofView[key] = box.checked;
      try {
        localStorage.setItem(PROOF_VIEW_KEY, JSON.stringify(proofView));
      } catch {
        // Not remembered.
      }
      proofsPanel.classList.toggle("tinted", proofView.tint);
      proofList.refilter();
    });
    return el("label", { title }, box, ` ${label}`);
  };
  const lineNumber = (n) => el("span", { className: "proof-line-no", textContent: String(n) });
  const stepCell = (step) => {
    if (!step) return "";
    const more = step.body.length && !proofView.subproofs ? [el("span", { className: "muted", textContent: `  (+${step.body.length} subproof lines)` })] : [];
    return [lineNumber(step.line), proofLine(step.text), ...more];
  };
  const bodyCell = (line) => (line ? [lineNumber(line.line), proofLine(line.text, 2 * line.depth)] : "");
  const fragmentOf = (nodes) => {
    const fragment = document.createDocumentFragment();
    fragment.append(...[nodes].flat());
    return fragment;
  };
  const ruleCell = (row) => {
    const [mine, theirs] = row.rule.split(" → ");
    const fragment = fragmentOf(el("span", { className: `proof-rule pr-${familyOf(mine)}`, textContent: mine }));
    if (theirs) fragment.append(" → ", el("span", { className: `proof-rule pr-${familyOf(theirs)}`, textContent: theirs }));
    return fragment;
  };
  const proofList = comparisonList({
    headings: ["rule", "status", "cps", "kernel proof"],
    statusText: PROOF_STATUS_TEXT,
    filterPlaceholder: "filter rules and steps",
    cells: (row) => (row.parent
      ? ["", fragmentOf(bodyCell(row.left)), fragmentOf(bodyCell(row.right))]
      : [ruleCell(row), fragmentOf(stepCell(row.left)), fragmentOf(stepCell(row.right))]),
    rowClass: (row) => `fam fam-${familyOf((row.parent ?? row).rule.split(" → ")[0])}${row.parent ? " proof-body-row" : ""}`,
    // A step's subproof lines, side by side, the shorter side padded with blanks.
    expand: (row) => {
      if (!proofView.subproofs) return [];
      const left = row.left?.body ?? [];
      const right = row.right?.body ?? [];
      return Array.from({ length: Math.max(left.length, right.length) }, (_, k) => ({
        parent: row, status: "body", left: left[k] ?? null, right: right[k] ?? null,
      }));
    },
    controls: [
      checkbox("subproofs", "subproof lines", "Show the lines of each step's subproofs (VeriPB's elaboration writes out the subproofs cps leaves to the checker: blank on cps's side)"),
      checkbox("tint", "tint by rule", "Tint each row by its rule"),
    ],
    search: (row) => `${row.rule} ${row.left?.text ?? ""} ${row.right?.text ?? ""}`,
    differs: (row) => !PROOF_ALIKE.has(row.status),
    detail(row) {
      const lines = (step) => {
        const pre = el("pre");
        [step, ...step.body].forEach((line, k) => pre.append(...(k ? ["\n"] : []), lineNumber(line.line), proofLine(line.text, 2 * (line.depth ?? 0))));
        return pre;
      };
      const side = (title, step) => el("div", { className: "cmp-side" },
        el("h4", { textContent: title }),
        step ? lines(step) : el("pre", { textContent: "(none)" }),
        ...(step?.compared ? [el("div", { className: "muted", textContent: "compared as" }), el("pre", { textContent: step.compared })] : []));
      return [
        el("div", { className: "cmp-detail-head", textContent: `${row.rule}: ${PROOF_STATUS_TEXT[row.status]}` }),
        el("div", { className: "cmp-sides" },
          side(`cps: ${stem}.pbp`, row.left),
          side(`kernel proof: ${stem}.core.pbp`, row.right))];
    },
  });
  const proofSide = () => el("div", { className: "proof-head" });
  const proofHeads = { left: proofSide(), right: proofSide() };
  const proofsPanel = el("div", { className: `certify-panel certify-proofs${proofView.tint ? " tinted" : ""}`, hidden: true },
    el("div", { className: "proof-heads" }, proofHeads.left, proofHeads.right), ...proofList.parts);

  root.append(toolbar, pipeline, certificate, viewBar, encodingsPanel, proofsPanel);

  let view = "encodings";
  function showView(name) {
    view = name;
    for (const [key, tab] of Object.entries(views)) tab.setAttribute("aria-selected", String(key === name));
    encodingsPanel.hidden = name !== "encodings";
    proofsPanel.hidden = name !== "proofs";
    if (name === "proofs") compareProofFiles();
    else if (encodings.statusText) host.setStatus(encodings.statusText);
  }
  for (const [key, tab] of Object.entries(views)) {
    tab.setAttribute("role", "tab");
    tab.addEventListener("click", () => showView(key));
  }

  // ---- Stems ----
  function stems() {
    const found = new Set([host.formulaStem(), host.solvedStem()].filter(Boolean));
    for (const name of names) {
      const s = stemOf(name);
      if (s) found.add(s);
    }
    return [...found].sort();
  }
  function renderPicker() {
    const all = stems();
    stem = [chosen, host.formulaStem(), host.solvedStem(), all[0]].find((s) => s && all.includes(s)) ?? null;
    picker.replaceChildren(...all.map((s) => el("option", { value: s, textContent: s, selected: s === stem })));
    picker.disabled = !all.length;
    if (!all.length) picker.append(el("option", { textContent: "no files yet" }));
  }
  picker.addEventListener("change", () => {
    chosen = picker.value;
    refresh();
  });

  // ---- Pipeline ----
  const has = (name) => names.has(name);
  function fileChip(name, what, present = has(name)) {
    return el("span", { className: `pipe-file${present ? "" : " missing"}`, textContent: name, title: present ? what : `${what}: not in the files panel` });
  }
  function stepChip(label, state, title) {
    return el("span", { className: `pipe-step ${state}`, textContent: label, title });
  }
  /** Each Certify step's state for the shown stem: "" (not run), running, done or failed. */
  function stepStates() {
    const c = stem && certification.certificate(stem);
    const states = { encode: "", elaborate: "", check: "" };
    if (!c) return states;
    const at = STEP_ORDER.indexOf(c.step ?? "encode");
    for (const step of ["encode", "elaborate", "check"]) {
      const i = STEP_ORDER.indexOf(step);
      states[step] = i < at ? "done" : i > at ? "" : c.state === "running" ? "running" : c.state === "failed" ? "failed" : "done";
    }
    if (c.stale) for (const step of Object.keys(states)) if (states[step] === "done") states[step] = "stale";
    return states;
  }
  // Four lines: each encoding, and under it the proof checked against it.
  //   Solve    scp → cps → opb, pbp
  //   Verify   opb, pbp → VeriPB → verdict               (Verify)
  //   Certify  scp → encode → cake.opb
  //   Verify   cake.opb, pbp → elaborate → core.pbp → check → verdict   (Certify)
  function renderPipeline() {
    if (!stem) {
      pipeline.replaceChildren(el("p", { className: "muted", textContent: "Solve a model (Solve tab), or add a model and its proof to the files panel, to certify it here." }));
      return;
    }
    const modelPresent = has(`${stem}.scp`) || host.solvedStem() === stem;
    const s = stepStates();
    const c = certification.certificate(stem);
    const v = certification.verification(stem);
    const vState = !v ? "" : v.state === "verified" ? (v.stale ? "stale" : "done") : v.state;
    const arrow = () => el("span", { className: "pipe-arrow", textContent: "→" });
    const row = (name, sub, ...parts) => el("div", { className: `pipe-row${sub ? " pipe-sub" : ""}` },
      el("span", { className: "pipe-name", textContent: name }), ...parts);
    pipeline.replaceChildren(
      row("Solve", false,
        fileChip(`${stem}.scp`, "the model", modelPresent), arrow(),
        stepChip("cps", solvingStem === stem ? "running" : has(`${stem}.opb`) ? "done" : "", "cp-solver writes its encoding and proof (Solve, here or in the Solve tab)"), arrow(),
        fileChip(`${stem}.opb`, "cps's encoding"), fileChip(`${stem}.pbp`, "cps's proof")),
      row("Verify", true,
        fileChip(`${stem}.opb`, "cps's encoding"), fileChip(`${stem}.pbp`, "cps's proof"), arrow(),
        stepChip("VeriPB", vState, `VeriPB checks ${stem}.pbp against cps's encoding (this browser; Verify runs it)`), arrow(),
        el("span", {
          className: `pipe-verdict ${vState === "running" ? "" : vState}`,
          textContent: v?.state === "verified" ? `✓ ${v.verdict}` : v?.state === "failed" ? "✗ not verified" : "verdict",
        })),
      row("Certify", false,
        fileChip(`${stem}.scp`, "the model", modelPresent), arrow(),
        stepChip("encode", s.encode, "CakePB-CP encodes the model (server)"), arrow(),
        fileChip(`${stem}.cake.opb`, "CakePB-CP's encoding")),
      row("Verify", true,
        fileChip(`${stem}.cake.opb`, "CakePB-CP's encoding"), fileChip(`${stem}.pbp`, "cps's proof"), arrow(),
        stepChip("elaborate", s.elaborate, `VeriPB checks ${stem}.pbp against CakePB-CP's encoding and writes the kernel proof (this browser)${c?.elaborated ? `: ${c.elaborated}` : ""}`), arrow(),
        fileChip(`${stem}.core.pbp`, "the kernel proof"), arrow(),
        stepChip("check", s.check, "CakePB-CP checks the kernel proof (server)"), arrow(),
        el("span", {
          className: `pipe-verdict ${c?.state === "verified" ? (c.stale ? "stale" : "done") : c?.state === "failed" ? "failed" : ""}`,
          textContent: c?.state === "verified" ? `✓ ${c.headline}` : c?.state === "failed" ? "✗ not certified" : "verdict",
        })));
  }
  /** The Verify line's result for the shown stem, as a box like the certificate, or null. */
  function verificationView() {
    const v = stem && certification.verification(stem);
    if (!v) return null;
    const box = el("div", { className: `certificate verification ${v.state}${v.stale ? " stale" : ""}` },
      el("div", { className: "cert-head" },
        el("span", { className: "cert-label", textContent: "VeriPB" }),
        el("span", { className: "cert-verdict", textContent: v.state === "failed" ? `Not verified: ${v.verdict}` : v.verdict })),
      ...(v.state === "running" ? [] : [el("div", {
        className: "cert-detail",
        textContent: `${stem}.pbp against cps's encoding ${stem}.opb, in this browser${v.seconds ? ` in ${v.seconds < 1 ? `${Math.max(1, Math.round(v.seconds * 1000))} ms` : `${v.seconds.toFixed(1)} s`}` : ""}. Not formally verified: Certify checks the proof with CakePB-CP.`,
      })]),
      ...(v.lines.length ? [el("pre", { className: "cert-output", textContent: v.lines.join("\n") })] : []));
    if (v.stale) box.prepend(el("div", { className: "cert-detail", textContent: `Stale: ${stem}.opb or ${stem}.pbp has changed since it was verified.` }));
    return box;
  }

  // ---- Toolbar state and certificate ----
  let solvingStem = null;   // the stem Solve (here) is solving
  let solveNote = null;     // {stem, text}: how the last Solve here went
  function renderCertification() {
    const available = certification.available();
    const running = certification.running();
    const verifying = certification.verifying();
    const busy = running || verifying || solvingStem;
    const modelPresent = !!stem && (has(`${stem}.scp`) || host.modelStem() === stem);
    const otherSolve = !solvingStem && host.solving();
    solveButton.disabled = !!busy || !modelPresent || !!otherSolve;
    solveButton.title = solvingStem ? `Solving ${solvingStem}…`
      : otherSolve ? `The Solve tab is solving ${otherSolve}.`
      : busy ? "Wait for Verify or Certify to finish."
      : !modelPresent ? `Solve needs ${stem ?? "<stem>"}.scp, the model, in the files panel.`
      : `Solve ${stem}.scp with cps, in the Solve tab, which writes ${stem}.opb and ${stem}.pbp to the files panel`;
    const missing = stem ? certification.missing(stem, names) : "Choose a stem";
    const verifyMissing = !stem ? "Choose a stem"
      : [`${stem}.opb`, `${stem}.pbp`].filter((name) => !has(name)).join(" and ");
    verifyButton.disabled = !!verifying || !!solvingStem || !!verifyMissing;
    verifyButton.title = verifying ? `Verifying ${verifying}…`
      : verifyMissing ? `Verify needs ${verifyMissing} in the files panel (solve the model in the Solve tab).`
      : `Check ${stem}.pbp against cps's encoding ${stem}.opb with VeriPB (this browser), as the Verify tab's :check does`;
    certifyButton.hidden = !available;
    certifyButton.disabled = !!running || !!solvingStem || !!missing;
    certifyButton.title = running ? `Certifying ${running}…` : missing ? `${missing}.`
      : `Check ${stem}.pbp for the model ${stem}.scp with CakePB-CP, the verified checker`;
    stopButton.hidden = !busy;
    picker.disabled = !!busy || picker.options.length === 0;
    provenance.textContent = certification.provenance() ?? "";
    note.textContent = solvingStem ? `Solving ${solvingStem}.scp (Solve tab)…`
      : solveNote?.stem === stem ? solveNote.text
      : !available ? "The CakePB-CP service is not available here: Certify cannot run, but files in the files panel can still be solved, verified and compared."
      : missing && stem ? `${missing}.` : "";
    const views = [verificationView(), stem && certification.certificateView(stem)].filter(Boolean);
    certificate.replaceChildren(...views);
    certificate.hidden = !views.length;
    renderPipeline();
  }
  certifyButton.addEventListener("click", () => {
    if (stem) certification.certify(stem);
  });
  verifyButton.addEventListener("click", () => {
    if (stem) certification.verify(stem);
  });
  solveButton.addEventListener("click", async () => {
    if (!stem || solvingStem) return;
    solvingStem = stem;
    solveNote = null;
    renderCertification();
    const { solved, status } = await host.solve(stem);
    solveNote = { stem: solvingStem, text: solved ? `Solved ${solvingStem}: ${status}.` : `Not solved: ${status}.` };
    solvingStem = null;
    renderCertification();
  });
  stopButton.addEventListener("click", () => {
    if (solvingStem) host.stopSolve();
    certification.stop();
  });
  certification.onChange(renderCertification);

  // ---- Comparisons (compare-worker.js) ----
  let worker = null;
  let requests = 0;
  const pending = new Map();
  /** compare-worker.js's result for two files' texts: a Promise. */
  function compareIn(kind, left, right, formula = null) {
    worker ??= new Worker(new URL("../compare-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const done = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) done?.reject(new Error(data.error));
      else done?.resolve(data.result);
    };
    const id = ++requests;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, kind, left: decoder.decode(left), right: decoder.decode(right), formula: formula && decoder.decode(formula) });
    });
  }
  /**
   * A comparison's rows in a virtual list, with a summary, filters and the
   * selected row's detail: the Encodings and Proofs views.
   *   headings: the columns' titles (label, status, left, right);
   *   cells(row) -> [label, left, right] texts; search(row) -> the text the
   *   filter matches; differs(row) -> whether "differences only" keeps it;
   *   detail(row) -> elements; statusText: each status's text. Optional:
   *   rowClass(row) -> classes for its row; expand(row) -> rows shown under
   *   a row the filters keep (each with `parent`: the row); controls:
   *   elements after the filters.
   * -> { parts, summary, show(allRows), message(text), refilter(), statusText }
   */
  function comparisonList({ headings, cells, search, differs, detail, statusText, filterPlaceholder, rowClass, expand, controls: extra = [] }) {
    const summary = el("div", { className: "cmp-summary" });
    const onlyDifferences = el("input", { type: "checkbox" });
    const filter = el("input", { type: "search", className: "pane-filter", placeholder: filterPlaceholder });
    const controls = el("div", { className: "cmp-controls" },
      el("label", {}, onlyDifferences, " differences only"), filter, ...extra);
    const header = el("div", { className: "row cmp-row cmp-header" },
      ...["cmp-label", "cmp-status", "cmp-left", "cmp-right"].map((cls, k) => el("span", { className: cls, textContent: headings[k] })));
    const body = el("div", { className: "cmp-list" });
    const detailPanel = el("div", { className: "cmp-detail", hidden: true });
    const messageEl = el("p", { className: "muted cmp-message", hidden: true });
    let all = [];
    let rows = [];
    let selected = null;
    const list = createVirtualList({
      body,
      fetch: (start, count) => Promise.resolve({ total: rows.length, rows: rows.slice(start, start + count), generation: 0 }),
      render: (row) => {
        const [label, left, right] = cells(row);
        const owner = row.parent ?? row;
        const item = el("div", { className: `row cmp-row ${row.status} ${rowClass?.(row) ?? ""}${owner === selected ? " selected" : ""}` },
          el("span", { className: "cmp-label", title: typeof label === "string" ? label : "" }, label),
          el("span", { className: "cmp-status", textContent: statusText[row.status] ?? "" }),
          el("span", { className: "cmp-left" }, left),
          el("span", { className: "cmp-right" }, right));
        item.addEventListener("click", () => select(owner));
        return item;
      },
    });
    function select(row) {
      selected = selected === row ? null : row;
      list.redraw();
      detailPanel.hidden = !selected;
      if (selected) detailPanel.replaceChildren(...detail(selected));
    }
    function applyFilters() {
      const query = filter.value.trim().toLowerCase();
      rows = all.filter((row) => (!onlyDifferences.checked || differs(row)) && (!query || search(row).toLowerCase().includes(query)));
      if (expand) rows = rows.flatMap((row) => [row, ...expand(row)]);
      body.scrollTop = 0;
      list.refresh();
    }
    onlyDifferences.addEventListener("change", applyFilters);
    filter.addEventListener("input", applyFilters);
    const self = {
      parts: [summary, controls, messageEl, header, body, detailPanel],
      summary,
      statusText: "",
      /** Applies the filters again (after a change to what expand() or cells() give). */
      refilter: applyFilters,
      /** Shows rows; "differences only" is on when there are any. */
      show(allRows) {
        self.message("");
        all = allRows;
        selected = null;
        onlyDifferences.checked = all.some(differs);
        applyFilters();
      },
      /** Shows text in place of the rows (none: the rows). */
      message(text) {
        messageEl.textContent = text;
        messageEl.hidden = !text;
        for (const part of [summary, controls, header, body]) part.hidden = !!text;
        detailPanel.hidden = true;
        if (text) {
          all = rows = [];
          selected = null;
          list.refresh();
        }
      },
    };
    return self;
  }
  const countEl = (n, text, cls) => el("span", { className: `cmp-count ${cls}`, textContent: `${n.toLocaleString()} ${text}` });
  /** The files a comparison needs that are missing, as a sentence, or "". */
  function needs(files) {
    const missing = files.filter(([name]) => !has(name));
    return missing.length ? `Comparing needs ${missing.map(([name, how]) => `${name} (${how})`).join(" and ")}.` : "";
  }

  // ---- Encodings ----
  let encodingsFor = null;
  async function compareEncodings() {
    const key = filesKey;
    encodingsFor = key;
    encodings.statusText = "";
    if (!stem) return encodings.message("");
    const missing = needs([[`${stem}.opb`, "Solve writes it"], [`${stem}.cake.opb`, "Certify writes it, or add one to the files panel"]]);
    if (missing) return encodings.message(missing);
    encodings.message(`Comparing ${stem}.opb with ${stem}.cake.opb…`);
    const [left, right] = await Promise.all([host.getFile(`${stem}.opb`), host.getFile(`${stem}.cake.opb`)]);
    if (encodingsFor !== key) return;
    if (!left || !right) return encodings.message("The files are no longer in the files panel.");
    let result;
    try {
      result = await compareIn("opb", left, right);
    } catch (e) {
      if (encodingsFor === key) encodings.message(`The comparison failed: ${e.message}`);
      return;
    }
    if (encodingsFor === key) showEncodings(result);
  }
  function showEncodings(result) {
    const special = [];
    for (const [label, part] of [["objective", result.objective], ["preserved", result.preserved]]) {
      if (part.status === "none") continue;
      special.push({
        label: `(${label})`, status: part.status, left: part.left ? [part.left] : [], right: part.right ? [part.right] : [],
        leftNormal: part.leftNormal ? [part.leftNormal] : [], rightNormal: part.rightNormal ? [part.rightNormal] : [],
      });
    }
    const c = result.counts;
    const differing = c.differs + c["only-left"] + c["only-right"];
    const unreadable = result.unreadable.left.length + result.unreadable.right.length;
    encodings.show([...special, ...result.rows]);
    encodings.summary.replaceChildren(
      el("strong", { textContent: differing ? "The constraints differ" : "The constraints match" }),
      countEl(c.same, "same", "same"), countEl(c.differs, "differ", "differs"),
      countEl(c["only-left"], "only in cps", "only-left"), countEl(c["only-right"], "only in CakePB-CP", "only-right"),
      ...special.map((row) => el("span", { className: `cmp-count ${row.status}`, textContent: `${row.label.slice(1, -1)}: ${STATUS_TEXT[row.status]}` })),
      ...(unreadable ? [el("span", { className: "cmp-count differs", textContent: `${unreadable} unreadable statements` })] : []),
      el("span", { className: "muted", textContent: "compared in normal form (compare/opb.js), until OPBDiff" }));
    encodings.statusText = `${stem}: ${differing ? `${differing.toLocaleString()} constraints differ` : "the constraints match"}`;
    if (view === "encodings") host.setStatus(encodings.statusText);
  }

  // ---- Proofs ----
  let proofsFor = null;
  async function compareProofFiles() {
    const key = filesKey;
    if (proofsFor === key) {
      if (proofList.statusText) host.setStatus(proofList.statusText);
      return;
    }
    proofsFor = key;
    proofList.statusText = "";
    for (const side of Object.values(proofHeads)) side.replaceChildren();
    if (!stem) return proofList.message("");
    const files = [[`${stem}.pbp`, "cps's proof", proofHeads.left], [`${stem}.core.pbp`, "the kernel proof", proofHeads.right]];
    const data = await Promise.all(files.map(([name]) => (has(name) ? host.getFile(name) : null)));
    // CakePB-CP's encoding, for the IDs the kernel proof names constraints by.
    const encoding = has(`${stem}.cake.opb`) ? await host.getFile(`${stem}.cake.opb`) : null;
    if (proofsFor !== key) return;
    files.forEach(([name, what, head], k) => {
      if (!data[k]) {
        head.replaceChildren(el("h4", { textContent: name }), el("p", { className: "muted", textContent: `Not in the files panel: ${what}.` }));
        return;
      }
      const lines = decoder.decode(data[k]).split("\n");
      if (lines.at(-1) === "") lines.pop();
      const stats = proofStats(lines);
      head.replaceChildren(
        el("h4", { textContent: `${name}: ${what}` }),
        el("div", { className: "muted", textContent: `${lines.length.toLocaleString()} lines, ${bytes(data[k].byteLength)}` }),
        el("div", { className: "proof-rules", textContent: stats.rules.slice(0, 8).map(([r, n]) => `${r} ${n.toLocaleString()}`).join(" · ") }),
        ...(stats.conclusion ? [el("div", { className: "proof-conclusion", textContent: stats.conclusion })] : []));
    });
    const missing = needs([[`${stem}.pbp`, "Solve writes it"], [`${stem}.core.pbp`, "Certify writes it (VeriPB elaborates cps's proof against CakePB-CP's encoding), or add one to the files panel"]]);
    if (missing) return proofList.message(missing);
    proofList.message(`Comparing ${stem}.pbp with ${stem}.core.pbp step by step…`);
    let result;
    try {
      result = await compareIn("pbp", data[0], data[1], encoding);
    } catch (e) {
      if (proofsFor === key) proofList.message(`The comparison failed: ${e.message}`);
      return;
    }
    if (proofsFor === key) showProofs(result, !!encoding);
  }
  function showProofs(result, encoding) {
    const c = result.counts;
    const differing = c.differs + c["only-left"] + c["only-right"];
    // Where the kernel proof stops, if cps's proof goes on after it (the
    // elaboration stopped there).
    let last = result.rows.length;
    while (last > 0 && result.rows[last - 1].status === "only-left") last -= 1;
    const stops = last < result.rows.length && last > 0 ? result.rows[last - 1].left?.line : null;
    proofList.show(result.rows);
    proofList.summary.replaceChildren(
      el("strong", { textContent: differing ? "The steps differ" : "The steps line up" }),
      countEl(c.same, "same", "same"), ...(c.rewritten ? [countEl(c.rewritten, "rewritten", "rewritten")] : []),
      ...(c.paired ? [countEl(c.paired, "same rule", "paired")] : []), countEl(c.differs, "differ", "differs"),
      countEl(c["only-left"], "only in cps", "only-left"), countEl(c["only-right"], "only in the kernel proof", "only-right"),
      ...(stops ? [el("span", { className: "cmp-count differs", textContent: `the kernel proof stops after cps's line ${stops.toLocaleString()}` })] : []),
      el("span", {
        className: "muted",
        textContent: encoding
          ? "paired in order by rule (compare/pbp.js). same: the same constraint, solution, conclusion, or constraints named (cps's labels as the kernel proof's IDs) · rewritten: the same constraint, another rule"
          : `paired in order by rule (compare/pbp.js). same: the same constraint, solution or conclusion · rewritten: the same constraint, another rule · same rule: pol, del, …, not compared: naming cps's labels by the kernel proof's IDs needs ${stem}.cake.opb`,
      }));
    proofList.statusText = `${stem}: ${differing ? `${differing.toLocaleString()} proof steps differ` : "the proof steps line up"}`;
    if (view === "proofs") host.setStatus(proofList.statusText);
  }

  // ---- Changes ----
  function refresh() {
    renderPicker();
    const key = `${stem}|${stem ? ["scp", "opb", "pbp", "cake.opb", "core.pbp"]
      .map((ext) => host.files().find((f) => f.name === `${stem}.${ext}`)?.size ?? "-").join(",") : ""}`;
    const changed = key !== filesKey;
    filesKey = key;
    renderCertification();
    if (changed) {
      proofsFor = null;
      compareEncodings();
      if (view === "proofs") compareProofFiles();
    }
  }

  showView("encodings");
  refresh();

  return {
    open(next) {
      chosen = next;
      refresh();
    },
    filesChanged() {
      names = new Set(host.files().map((f) => f.name));
      refresh();
    },
    note(text) {
      note.textContent = text;
    },
    focus() {
      refresh();
      picker.focus();
    },
  };
}

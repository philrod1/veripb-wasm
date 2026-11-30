// Certify tab: certifies a stem's proof with CakePB-CP (modes/certification.js)
// and compares CakePB-CP's files with cps's: the encodings <stem>.cake.opb
// and <stem>.opb constraint by constraint (compare/opb.js, in
// compare-worker.js), and the proofs <stem>.core.pbp and <stem>.pbp side by
// side.
//
// mount(root, host) -> instance
//   host: { setStatus(text), files() -> [{name, size}], getFile(name) -> Promise<Uint8Array|null>,
//           certification, formulaStem() -> stem|null, solvedStem() -> stem|null }
//     files: the files panel's; formulaStem: the formula loaded in the Verify
//     tab; solvedStem: the Solve tab's last solve.
//   instance: { open(stem), filesChanged(), note(text), focus() }
//     open(stem): show stem; filesChanged(): the files panel's list has
//     changed; note(text): show a message (files added) in the toolbar.
//
// A stem's files: <stem>.scp (the model), <stem>.opb and <stem>.pbp (cps's
// encoding and proof), <stem>.cake.opb and <stem>.core.pbp (CakePB-CP's
// encoding and the kernel proof, which Certify writes).

import { createVirtualList } from "./vlist.js";
import { createLineList } from "./linelist.js";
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

/** The stem a file belongs to, or null. */
function stemOf(name) {
  return name.match(/^(.+?)(\.cake\.opb|\.core\.pbp|\.opb|\.pbp|\.scp)$/i)?.[1] ?? null;
}

/** A proof's statistics: lines, rules (first word of each step, counted), conclusion line. */
function proofStats(lines) {
  const rules = new Map();
  let conclusion = null;
  for (const line of lines) {
    const word = line.trim().split(/\s+/, 1)[0];
    if (!word || word.startsWith("*") || word === "pseudo-Boolean") continue;
    if (word === "conclusion") conclusion = line.trim();
    const rule = word.startsWith("@") ? line.trim().split(/\s+/)[1] ?? word : word;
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
  const certifyButton = button("Certify", "Check the proof with CakePB-CP, the verified checker");
  certifyButton.classList.add("primary");
  const stopButton = button("Stop", "Stop the certification");
  stopButton.hidden = true;
  const note = el("span", { className: "certify-note" });
  note.setAttribute("aria-live", "polite");
  const provenance = el("span", { className: "certify-provenance" });
  const toolbar = el("div", { className: "certify-bar" },
    el("label", { className: "certify-label", textContent: "Stem " }, picker), certifyButton, stopButton, note, provenance);

  // ---- Pipeline and certificate ----
  const pipeline = el("div", { className: "certify-pipeline" });
  const certificate = el("div", { className: "certify-certificate" });

  // ---- Encodings and Proofs ----
  const views = {
    encodings: el("button", { type: "button", className: "tab", textContent: "Encodings" }),
    proofs: el("button", { type: "button", className: "tab", textContent: "Proofs" }),
  };
  const viewBar = el("div", { className: "certify-views", role: "tablist" }, views.encodings, views.proofs);
  const summary = el("div", { className: "cmp-summary" });
  const onlyDifferences = el("input", { type: "checkbox" });
  const filter = el("input", { type: "search", className: "pane-filter", placeholder: "filter labels" });
  const controls = el("div", { className: "cmp-controls" },
    el("label", {}, onlyDifferences, " differences only"), filter);
  const header = el("div", { className: "row cmp-row cmp-header" },
    el("span", { className: "cmp-label", textContent: "label" }), el("span", { className: "cmp-status", textContent: "status" }),
    el("span", { className: "cmp-left", textContent: "cps" }), el("span", { className: "cmp-right", textContent: "CakePB-CP" }));
  const listBody = el("div", { className: "cmp-list" });
  const detail = el("div", { className: "cmp-detail", hidden: true });
  const encodingsMessage = el("p", { className: "muted cmp-message", hidden: true });
  const encodingsPanel = el("div", { className: "certify-panel certify-encodings" },
    summary, controls, encodingsMessage, header, listBody, detail);

  const proofSide = (title) => {
    const head = el("div", { className: "proof-head" });
    const body = el("div", { className: "proof-body" });
    const lines = [];
    return { title, head, body, lines, list: null, element: el("div", { className: "proof-side" }, head, body) };
  };
  const proofs = { left: proofSide("cps"), right: proofSide("CakePB-CP kernel proof") };
  const proofsPanel = el("div", { className: "certify-panel certify-proofs", hidden: true },
    proofs.left.element, proofs.right.element);

  root.append(toolbar, pipeline, certificate, viewBar, encodingsPanel, proofsPanel);

  let view = "encodings";
  function showView(name) {
    view = name;
    for (const [key, tab] of Object.entries(views)) tab.setAttribute("aria-selected", String(key === name));
    encodingsPanel.hidden = name !== "encodings";
    proofsPanel.hidden = name !== "proofs";
    if (name === "proofs") renderProofs();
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
  function renderPipeline() {
    if (!stem) {
      pipeline.replaceChildren(el("p", { className: "muted", textContent: "Solve a model (Solve tab), or add a model and its proof to the files panel, to certify it here." }));
      return;
    }
    const modelPresent = has(`${stem}.scp`) || host.solvedStem() === stem;
    const s = stepStates();
    const c = certification.certificate(stem);
    const arrow = () => el("span", { className: "pipe-arrow", textContent: "→" });
    pipeline.replaceChildren(
      el("div", { className: "pipe-row" },
        el("span", { className: "pipe-name", textContent: "Solve" }),
        fileChip(`${stem}.scp`, "the model", modelPresent), arrow(),
        stepChip("cps", has(`${stem}.opb`) ? "done" : "", "cp-solver writes its encoding and proof (Solve tab)"), arrow(),
        fileChip(`${stem}.opb`, "cps's encoding"), fileChip(`${stem}.pbp`, "cps's proof")),
      el("div", { className: "pipe-row" },
        el("span", { className: "pipe-name", textContent: "Certify" }),
        fileChip(`${stem}.scp`, "the model", modelPresent), arrow(),
        stepChip("encode", s.encode, "CakePB-CP encodes the model (server)"), arrow(),
        fileChip(`${stem}.cake.opb`, "CakePB-CP's encoding"), arrow(),
        stepChip("elaborate", s.elaborate, `VeriPB checks ${stem}.pbp against CakePB-CP's encoding and writes the kernel proof (this browser)`), arrow(),
        fileChip(`${stem}.core.pbp`, "the kernel proof"), arrow(),
        stepChip("check", s.check, "CakePB-CP checks the kernel proof (server)"), arrow(),
        el("span", {
          className: `pipe-verdict ${c?.state === "verified" ? (c.stale ? "stale" : "done") : c?.state === "failed" ? "failed" : ""}`,
          textContent: c?.state === "verified" ? `✓ ${c.headline}` : c?.state === "failed" ? "✗ not certified" : "verdict",
        })));
  }

  // ---- Toolbar state and certificate ----
  function renderCertification() {
    const available = certification.available();
    const running = certification.running();
    const missing = stem ? certification.missing(stem, names) : "Choose a stem";
    certifyButton.hidden = !available;
    certifyButton.disabled = !!running || !!missing;
    certifyButton.title = running ? `Certifying ${running}…` : missing ? `${missing}.`
      : `Check ${stem}.pbp for the model ${stem}.scp with CakePB-CP, the verified checker`;
    stopButton.hidden = !running;
    picker.disabled = !!running || picker.options.length === 0;
    provenance.textContent = certification.provenance() ?? "";
    note.textContent = !available ? "The CakePB-CP service is not available here: Certify cannot run, but files in the files panel can still be compared."
      : missing && stem ? `${missing}.` : "";
    const view = stem && certification.certificateView(stem);
    certificate.replaceChildren(...(view ? [view] : []));
    certificate.hidden = !view;
    renderPipeline();
  }
  certifyButton.addEventListener("click", () => {
    if (stem) certification.certify(stem);
  });
  stopButton.addEventListener("click", () => certification.stop());
  certification.onChange(renderCertification);

  // ---- Encodings ----
  let compared = null;     // compareOpb's result for the shown stem, or null
  let rows = [];           // the rows shown, after the filters
  let selected = null;
  let worker = null;
  let request = 0;
  const list = createVirtualList({
    body: listBody,
    fetch: (start, count) => Promise.resolve({ total: rows.length, rows: rows.slice(start, start + count), generation: 0 }),
    render: (row) => {
      const item = el("div", { className: `row cmp-row ${row.status}${row === selected ? " selected" : ""}` },
        el("span", { className: "cmp-label", textContent: row.label ?? "(unlabelled)", title: row.label ?? "" }),
        el("span", { className: "cmp-status", textContent: STATUS_TEXT[row.status] }),
        el("span", { className: "cmp-left", textContent: row.left.join(" ") }),
        el("span", { className: "cmp-right", textContent: row.right.join(" ") }));
      item.addEventListener("click", () => select(row));
      return item;
    },
  });
  function select(row) {
    selected = selected === row ? null : row;
    list.redraw();
    detail.hidden = !selected;
    if (!selected) return;
    const side = (title, written, normal) => el("div", { className: "cmp-side" },
      el("h4", { textContent: title }),
      el("pre", { textContent: written.length ? written.join("\n") : "(none)" }),
      el("div", { className: "muted", textContent: "normal form" }),
      el("pre", { textContent: normal.length ? normal.join("\n") : "(none)" }));
    detail.replaceChildren(
      el("div", { className: "cmp-detail-head", textContent: `${selected.label ?? "(unlabelled)"}: ${STATUS_TEXT[selected.status]}` }),
      el("div", { className: "cmp-sides" },
        side(`cps: ${stem}.opb`, selected.left, selected.leftNormal),
        side(`CakePB-CP: ${stem}.cake.opb`, selected.right, selected.rightNormal)));
  }
  function applyFilters() {
    const query = filter.value.trim().toLowerCase();
    const all = compared?.allRows ?? [];
    rows = all.filter((row) => (!onlyDifferences.checked || row.status !== "same")
      && (!query || (row.label ?? "").toLowerCase().includes(query)));
    listBody.scrollTop = 0;
    list.refresh();
  }
  onlyDifferences.addEventListener("change", applyFilters);
  filter.addEventListener("input", applyFilters);

  function encodingsMessageText(text) {
    encodingsMessage.textContent = text;
    encodingsMessage.hidden = !text;
    for (const part of [summary, controls, header, listBody]) part.hidden = !!text;
    detail.hidden = true;
  }
  async function compareEncodings() {
    compared = null;
    selected = null;
    rows = [];
    list.refresh();
    if (!stem) return encodingsMessageText("");
    const missing = [[`${stem}.opb`, "solve the model (Solve tab)"], [`${stem}.cake.opb`, "Certify writes it, or add one to the files panel"]]
      .filter(([name]) => !has(name));
    if (missing.length) {
      return encodingsMessageText(`Comparing needs ${missing.map(([name, how]) => `${name} (${how})`).join(" and ")}.`);
    }
    encodingsMessageText(`Comparing ${stem}.opb with ${stem}.cake.opb…`);
    const [left, right] = await Promise.all([host.getFile(`${stem}.opb`), host.getFile(`${stem}.cake.opb`)]);
    if (!left || !right) return encodingsMessageText("The files are no longer in the files panel.");
    const id = ++request;
    worker ??= new Worker(new URL("../compare-worker.js", import.meta.url), { type: "module" });
    const shownStem = stem;
    worker.onmessage = ({ data }) => {
      if (data.id !== request || shownStem !== stem) return;
      if (data.error) return encodingsMessageText(`The comparison failed: ${data.error}`);
      showComparison(data.result);
    };
    worker.postMessage({ id, left: decoder.decode(left), right: decoder.decode(right) });
  }
  function showComparison(result) {
    encodingsMessageText("");
    const special = [];
    for (const [label, part] of [["objective", result.objective], ["preserved", result.preserved]]) {
      if (part.status === "none") continue;
      special.push({
        label: `(${label})`, status: part.status, left: part.left ? [part.left] : [], right: part.right ? [part.right] : [],
        leftNormal: part.leftNormal ? [part.leftNormal] : [], rightNormal: part.rightNormal ? [part.rightNormal] : [],
      });
    }
    compared = { ...result, allRows: [...special, ...result.rows] };
    const c = result.counts;
    const differing = c.differs + c["only-left"] + c["only-right"];
    const part = (n, text, cls) => el("span", { className: `cmp-count ${cls}`, textContent: `${n.toLocaleString()} ${text}` });
    const unreadable = result.unreadable.left.length + result.unreadable.right.length;
    summary.replaceChildren(
      el("strong", { textContent: differing ? "The constraints differ" : "The constraints match" }),
      part(c.same, "same", "same"), part(c.differs, "differ", "differs"),
      part(c["only-left"], "only in cps", "only-left"), part(c["only-right"], "only in CakePB-CP", "only-right"),
      ...special.map((row) => el("span", { className: `cmp-count ${row.status}`, textContent: `${row.label.slice(1, -1)}: ${STATUS_TEXT[row.status]}` })),
      ...(unreadable ? [el("span", { className: "cmp-count differs", textContent: `${unreadable} unreadable statements` })] : []),
      el("span", { className: "muted", textContent: "compared in normal form (compare/opb.js), until OPBDiff" }));
    onlyDifferences.checked = differing > 0 || special.some((row) => row.status !== "same");
    applyFilters();
    host.setStatus(`${stem}: ${differing ? `${differing.toLocaleString()} constraints differ` : "the constraints match"}`);
  }

  // ---- Proofs ----
  let proofsFor = null;
  async function renderProofs() {
    const key = filesKey;
    if (!stem || proofsFor === key) return;
    proofsFor = key;
    for (const [side, name, what] of [[proofs.left, `${stem}.pbp`, "cps's proof"], [proofs.right, `${stem}.core.pbp`, "the kernel proof (VeriPB elaborates cps's proof against CakePB-CP's encoding; Certify writes it)"]]) {
      side.lines.length = 0;
      const data = has(name) ? await host.getFile(name) : null;
      if (proofsFor !== key) return;
      if (!data) {
        side.head.replaceChildren(el("h4", { textContent: name }), el("p", { className: "muted", textContent: `Not in the files panel: ${what}.` }));
        side.list?.update();
        continue;
      }
      side.lines.push(...decoder.decode(data).split("\n"));
      if (side.lines.at(-1) === "") side.lines.pop();
      const stats = proofStats(side.lines);
      side.head.replaceChildren(
        el("h4", { textContent: `${name}: ${what.split(" (")[0]}` }),
        el("div", { className: "muted", textContent: `${side.lines.length.toLocaleString()} lines, ${bytes(data.byteLength)}` }),
        el("div", { className: "proof-rules", textContent: stats.rules.slice(0, 8).map(([r, n]) => `${r} ${n.toLocaleString()}`).join(" · ") }),
        ...(stats.conclusion ? [el("div", { className: "proof-conclusion", textContent: stats.conclusion })] : []));
      side.list ??= createLineList(side.body, side.lines);
      side.list.update();
    }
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
      if (view === "proofs") renderProofs();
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

// Certify (the Verify tab): checks a proof with CakePB-CP, the formally
// verified checker, through certify-worker.js and the CakePB-CP service
// (cake-service, `api/cake/`). For a formula <stem>.opb the proof is
// <stem>.pbp from the files panel, and the model is the text the Solver tab
// solved to write it, else <stem>.scp from the files panel. Certify adds
// <stem>.cake.opb (CakePB-CP's encoding of the model) and <stem>.core.pbp
// (the kernel proof) to the files panel. Certificates are kept per stem;
// one whose model or proof has changed since is stale.
//
// createCertification({ getFile, putFile, solved, onChange }) -> certification
//   getFile(name) -> Promise<Uint8Array|null>, putFile(name, bytes): the files panel's;
//   solved(stem) -> Uint8Array|null: the model the Solver tab last solved as <stem>;
//   onChange(): availability, progress or a certificate has changed.
// certification: { available() -> bool (the service answered), running() -> stem|null,
//   missing(stem, names) -> reason|null  (names: the files panel's names),
//   certify(stem), stop(), filesChanged(), section(stem, names) -> element }

import { bytes } from "../resources.js";

const STEPS = {
  encode: "CakePB-CP encodes the model (server)…",
  elaborate: "VeriPB elaborates the proof (this browser)…",
  check: "CakePB-CP checks the kernel proof (server)…",
};

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/** SHA-256 of `data` as hex, or null where the browser has no crypto.subtle (not a secure context). */
async function sha256(data) {
  if (!data || !globalThis.crypto?.subtle) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const short = (hash) => `${hash.slice(0, 12)}…`;
const duration = (s) => (s < 1 ? `${Math.max(1, Math.round(s * 1000))} ms` : `${s.toFixed(s < 10 ? 2 : 1)} s`);

export function createCertification({ getFile, putFile, solved, onChange }) {
  let cake = null;       // the service's /version: {version, limits}
  let worker = null;
  let current = null;    // the stem being certified
  // stem -> {state: "running" | "verified" | "failed", headline, details, lines, hashes, stale}
  const certificates = new Map();

  fetch("api/cake/version").then((r) => (r.ok ? r.json() : null)).then((info) => {
    if (!info?.limits) return;
    cake = info;
    onChange();
  }).catch(() => {});

  /** cake_pb_cp's provenance, from the service's version lines. */
  function provenance() {
    const commit = (name) => cake.version.find((l) => l.startsWith(`${name}:`))?.split(/\s+/)[1]?.slice(0, 7);
    const built = [["CakeML", commit("CakeML")], ["HOL4", commit("HOL4")]].filter(([, c]) => c).map((p) => p.join(" "));
    return `cake_pb_cp${built.length ? `, built with ${built.join(" and ")}` : ""}`;
  }

  /** The model and proof Certify uses for `stem`, as they are now. */
  async function inputs(stem) {
    const fromSolver = solved(stem);
    return {
      model: fromSolver ?? await getFile(`${stem}.scp`),
      modelSource: fromSolver ? "as solved in the Solver tab" : "from the files panel",
      pbp: await getFile(`${stem}.pbp`),
    };
  }

  function missing(stem, names) {
    const needs = [];
    if (!solved(stem) && !names.has(`${stem}.scp`)) needs.push(`${stem}.scp (the model)`);
    if (!names.has(`${stem}.pbp`)) needs.push(`${stem}.pbp (the proof)`);
    return needs.length ? `Certify needs ${needs.join(" and ")}, in the files panel` : null;
  }

  function set(stem, certificate) {
    certificates.set(stem, { ...certificates.get(stem), stale: false, details: [], lines: [], ...certificate });
    onChange();
  }

  function finish() {
    current = null;
    onChange();
  }

  async function certify(stem) {
    if (!cake || current) return;
    current = stem;
    set(stem, { state: "running", headline: STEPS.encode, hashes: null });
    const { model, modelSource, pbp } = await inputs(stem);
    if (!model || !pbp) {
      set(stem, { state: "failed", headline: `Not certified: ${stem}.${model ? "pbp" : "scp"} is not in the files panel` });
      finish();
      return;
    }
    const hashes = { model: await sha256(model), pbp: await sha256(pbp) };
    worker ??= new Worker(new URL("../certify-worker.js", import.meta.url), { type: "module" });
    worker.onerror = (event) => {
      worker = null;
      set(stem, { state: "failed", headline: `Not certified: ${event.message ?? "the worker could not start"}`, hashes });
      finish();
    };
    worker.onmessage = ({ data: msg }) => {
      if (msg.type === "step") {
        set(stem, { state: "running", headline: STEPS[msg.step], hashes });
      } else if (msg.type === "failed") {
        const step = { encode: "encoding", elaborate: "elaboration", check: "checking" }[msg.step];
        if (msg.opb) putFile(`${stem}.cake.opb`, msg.opb);
        set(stem, {
          state: "failed", headline: `Not certified: ${step ? `${step}: ` : ""}${msg.text}`, hashes, lines: msg.output,
          details: msg.opb ? [`CakePB-CP's encoding of the model is in the files panel: ${stem}.cake.opb.`] : [],
        });
        finish();
      } else if (msg.type === "done") {
        const { opb, core, result } = msg;
        putFile(`${stem}.cake.opb`, opb);
        putFile(`${stem}.core.pbp`, core);
        const details = [
          `Model: ${stem}.scp ${modelSource} · sha256 ${short(result.model_sha256)}`,
          `Kernel proof: ${stem}.core.pbp (${bytes(core.byteLength)}), elaborated from ${stem}.pbp · sha256 ${short(result.proof_sha256)}`,
          `Checked in ${duration(result.seconds)} by ${provenance()}. ${stem}.cake.opb and ${stem}.core.pbp are in the files panel.`,
        ];
        set(stem, result.verified
          ? { state: "verified", headline: result.verdict, details, hashes }
          : { state: "failed", headline: "Not certified: CakePB-CP rejected the kernel proof", details, lines: result.output, hashes });
        finish();
      }
    };
    worker.postMessage({ type: "certify", stem, model, pbp, limit: cake.limits.proof });
  }

  function stop() {
    if (!current) return;
    worker?.terminate();
    worker = null;
    set(current, { state: "failed", headline: "Stopped." });
    finish();
  }

  // A certificate is stale once its model or proof differs from what was certified.
  let checking = Promise.resolve();
  function filesChanged() {
    checking = checking.then(async () => {
      let changed = false;
      for (const [stem, certificate] of certificates) {
        if (stem === current || !certificate.hashes?.model || !certificate.hashes?.pbp) continue;
        const now = await inputs(stem);
        const stale = await sha256(now.model) !== certificate.hashes.model || await sha256(now.pbp) !== certificate.hashes.pbp;
        if (stale !== certificate.stale) {
          certificate.stale = stale;
          changed = true;
        }
      }
      if (changed) onChange();
    });
  }

  function section(stem, names) {
    const body = el("section", { className: "extra extra-certification", hidden: !cake },
      el("h3", { textContent: "Certification (CakePB-CP)" }));
    if (!cake) return body;
    const certificate = stem && certificates.get(stem);
    if (!certificate) {
      const reason = stem ? missing(stem, names) : "Certify needs a formula <stem>.opb";
      body.append(el("p", {
        className: "muted",
        textContent: reason ? `Not certified. ${reason}.`
          : `Not certified. Certify checks ${stem}.pbp for the model ${stem}.scp with CakePB-CP, the verified checker: `
            + "CakePB-CP encodes the model (server), VeriPB elaborates the proof (this browser), CakePB-CP checks the result (server).",
      }));
      return body;
    }
    const box = el("div", { className: `certificate ${certificate.state}${certificate.stale ? " stale" : ""}` },
      el("div", { className: "cert-head" },
        el("span", { className: "cert-label", textContent: "CakePB-CP" }),
        el("span", { className: "cert-verdict", textContent: certificate.headline })),
      ...certificate.details.map((text) => el("div", { className: "cert-detail", textContent: text })),
      ...(certificate.lines.length ? [el("pre", { className: "cert-output", textContent: certificate.lines.join("\n") })] : []));
    box.setAttribute("aria-live", "polite");
    if (certificate.stale) {
      box.title = `${stem}.scp or ${stem}.pbp has changed since it was certified`;
      body.append(el("p", { className: "muted", textContent: `Stale: ${box.title}.` }));
    }
    body.append(box);
    if (certificate.state === "running") {
      const stopButton = el("button", { type: "button", className: "cmd", textContent: "Stop" });
      stopButton.addEventListener("click", stop);
      body.append(stopButton);
    }
    return body;
  }

  return {
    available: () => !!cake,
    running: () => current,
    missing,
    certify,
    stop,
    filesChanged,
    section,
  };
}

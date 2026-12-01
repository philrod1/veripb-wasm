// Module worker for the Certify tab: the CakePB-CP chain for a
// model and the proof cp-solver wrote for it.
//   1. encode: the CakePB-CP service (cake-service, `POST api/cake/encode`)
//      returns CakePB-CP's own OPB for the model;
//   2. elaborate: pkg/veripb.wasm checks the proof against that OPB and
//      writes the kernel proof
//      (`veripb --force-checked-deletion <stem>.cake.opb <stem>.pbp --elaborate <stem>.core.pbp`);
//   3. check: the service runs cake_pb_cp on the model and the kernel proof
//      (`POST api/cake/check`).
// Only steps 1 and 3 need the service; cake_pb_cp is the verified checker.
// Also, without the service: verify, pkg/veripb.wasm checking the proof
// against cp-solver's own encoding (`veripb <stem>.opb <stem>.pbp`).
// Stopping is terminating the worker.
//
// Page -> worker: {type: "certify", stem, model, pbp, limit}  model, pbp: the
//   .scp's and the proof's bytes; limit: the largest kernel proof the
//   service takes, in bytes
//                 | {type: "verify", stem, opb, pbp}  the encoding's and proof's bytes
// Worker -> page: {type: "step", step}  "encode" | "elaborate" | "check", as each starts
//                 | {type: "done", opb, core, result, elaborated}  opb, core:
//                   the encoding's and kernel proof's bytes (transferred);
//                   result: the service's check response; elaborated:
//                   VeriPB's verdict line on the proof against the encoding
//                 | {type: "failed", step, text, output, opb}  output: lines
//                   printed, if any; opb: the encoding's bytes, if step 1
//                   gave one (transferred)
//                 | {type: "verified", ok, verdict, output, seconds}  verify's
//                   result: ok if VeriPB verified the proof; verdict: its
//                   `s VERIFIED …` line, or its last line; output: the
//                   lines printed, if not ok

import { createRoot, readFile, runCommand, writeFile } from "./host.js";

const API = "api/cake/";
// Colours in VeriPB's messages.
const ANSI = /\x1b\[[0-9;]*m/g;
let veripb = null;
// The current certification's encoding, once step 1 gives it.
let encoded = null;

class StepFailure extends Error {
  constructor(step, text, output = []) {
    super(text);
    this.step = step;
    this.output = output;
  }
}

/** The service's error for `response`: its `{error}`, or the HTTP status. */
async function serviceError(response) {
  const text = await response.text();
  try {
    return JSON.parse(text).error ?? text;
  } catch {
    return `HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`;
  }
}

async function post(step, path, body) {
  let response;
  try {
    response = await fetch(API + path, { method: "POST", body });
  } catch (e) {
    throw new StepFailure(step, `the CakePB-CP service could not be reached: ${e.message}`);
  }
  if (!response.ok) throw new StepFailure(step, await serviceError(response));
  return response;
}

/** Runs pkg/veripb.wasm with `args` on files `{name: bytes}`: {exit, output, root}. */
async function runVeripb(step, args, files, options = {}) {
  if (!veripb) {
    const response = await fetch("pkg/veripb.wasm");
    if (!response.ok) throw new StepFailure(step, `pkg/veripb.wasm: HTTP ${response.status}`);
    veripb = await WebAssembly.compile(await response.arrayBuffer());
  }
  const root = createRoot();
  for (const [name, data] of Object.entries(files)) writeFile(root, name, data);
  const output = [];
  const exit = runCommand(veripb, ["veripb", ...args], root, {
    onStdout: (line) => output.push(line.replace(ANSI, "")),
    onStderr: (line) => output.push(line.replace(ANSI, "")),
    ...options,
  });
  return { exit, output, root };
}

const verdictOf = (output) => output.find((line) => line.startsWith("s VERIFIED")) ?? null;

async function verify({ stem, opb, pbp }) {
  const t0 = performance.now();
  const { exit, output } = await runVeripb("verify", [`/${stem}.opb`, `/${stem}.pbp`], { [`${stem}.opb`]: opb, [`${stem}.pbp`]: pbp });
  const verdict = verdictOf(output);
  const ok = exit === 0 && !!verdict;
  const last = output.filter((line) => line.trim()).at(-1) ?? `VeriPB exited with status ${exit}`;
  postMessage({ type: "verified", ok, verdict: verdict ?? last, output: ok ? [] : output.slice(-40), seconds: (performance.now() - t0) / 1000 });
}

async function certify({ stem, model, pbp, limit }) {
  postMessage({ type: "step", step: "encode" });
  encoded = null;
  const opb = new Uint8Array(await (await post("encode", "encode", model)).arrayBuffer());
  encoded = opb;

  postMessage({ type: "step", step: "elaborate" });
  const { exit, output, root } = await runVeripb("elaborate",
    ["--force-checked-deletion", `/${stem}.cake.opb`, `/${stem}.pbp`, "--elaborate", `/${stem}.core.pbp`],
    { [`${stem}.cake.opb`]: opb.slice(), [`${stem}.pbp`]: pbp },
    { watch: { path: `${stem}.core.pbp`, limit } });
  if (exit === -2) {
    throw new StepFailure("elaborate", `the kernel proof grew past the service's limit (${limit} bytes)`);
  }
  const elaborated = verdictOf(output);
  if (exit !== 0 || !elaborated) {
    throw new StepFailure("elaborate", "VeriPB did not accept the proof against CakePB-CP's encoding", output.slice(-40));
  }
  const core = readFile(root, `${stem}.core.pbp`).slice();

  postMessage({ type: "step", step: "check" });
  const form = new FormData();
  form.append("model", new Blob([model]), `${stem}.scp`);
  form.append("proof", new Blob([core]), `${stem}.core.pbp`);
  const result = await (await post("check", "check", form)).json();
  postMessage({ type: "done", opb, core, result, elaborated }, [opb.buffer, core.buffer]);
}

onmessage = async ({ data: message }) => {
  if (message.type === "verify") {
    try {
      await verify(message);
    } catch (e) {
      postMessage({ type: "verified", ok: false, verdict: e.message ?? String(e), output: [], seconds: 0 });
    }
    return;
  }
  if (message.type !== "certify") return;
  try {
    await certify(message);
  } catch (e) {
    const opb = encoded;
    postMessage({ type: "failed", step: e.step ?? null, text: e.message ?? String(e), output: e.output ?? [], opb },
      opb ? [opb.buffer] : []);
  }
};

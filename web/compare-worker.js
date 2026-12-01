// Module worker for the Certify tab's comparisons, so large files do not hold
// up the page: two OPB encodings (compare/opb.js) or a proof and its
// elaboration (compare/pbp.js).
//
// Page -> worker: {id, kind, left, right, formula}  kind "opb" or "pbp"; two
//   texts; formula (pbp): the encoding the kernel proof was elaborated
//   against, or null
// Worker -> page: {id, result}  compareOpb's or compareProofs's result | {id, error}

import { compareOpb } from "./compare/opb.js";
import { compareProofs } from "./compare/pbp.js";

const compare = { opb: compareOpb, pbp: compareProofs };

onmessage = ({ data: { id, kind, left, right, formula = null } }) => {
  try {
    postMessage({ id, result: compare[kind](left, right, { formula }) });
  } catch (e) {
    postMessage({ id, error: e.message ?? String(e) });
  }
};

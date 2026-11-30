// Module worker for the Certify tab's comparison of two OPB encodings
// (compare/opb.js), so a large encoding does not hold up the page.
//
// Page -> worker: {id, left, right}  two OPB texts
// Worker -> page: {id, result}  compareOpb's result | {id, error}

import { compareOpb } from "./compare/opb.js";

onmessage = ({ data: { id, left, right } }) => {
  try {
    postMessage({ id, result: compareOpb(left, right) });
  } catch (e) {
    postMessage({ id, error: e.message ?? String(e) });
  }
};

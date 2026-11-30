//! The CakePB-CP service: HTTP endpoints under `/api/cake/` that run
//! cake_pb_cp (see `cake.rs`) on what is posted.
//!
//! - `GET  /api/cake/version`: `{version, limits}`. `version` is
//!   cake_pb_cp's "Version details" lines (its build date and CakeML and
//!   HOL4 commits); `limits` the request limits.
//! - `POST /api/cake/encode`, body: a model (`.scp`). 200: CakePB-CP's OPB
//!   for it (`cake_pb_cp model.scp`), as text. 422 `{error}`: cake_pb_cp
//!   could not encode it.
//! - `POST /api/cake/check`, multipart/form-data with fields `model` (the
//!   `.scp`) and `proof` (a kernel proof, as `veripb --elaborate` writes
//!   it). 200 `{verified, verdict, output, model_sha256, proof_sha256,
//!   seconds}`: `cake_pb_cp model.scp proof.pbp`. `verified` is true when it
//!   printed an `s VERIFIED ...` line, which is `verdict`; `output` is what
//!   it printed (no comment lines past the first 200 lines).
//!
//! Posted files are checked first (`input.rs`): a model must be one
//! s-expression of text, a kernel proof text with VeriPB's proof header.
//!
//! Errors are `{error}` with status 400 (malformed request, or a file that
//! fails those checks), 413 (a part over its limit), 422 (encoding failed,
//! past the OPB size limit, or stopped past the memory limit), 503 (busy;
//! with Retry-After), 504 (past the time limit) or 500.

pub mod cake;
pub mod input;

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use cake::{Cake, Failure, Output};

const MIB: u64 = 1024 * 1024;
/// Lines of a check's output returned.
const OUTPUT_LINES: usize = 200;
/// The most a check may print: its verdict and messages.
const CHECK_OUTPUT_LIMIT: u64 = MIB;

#[derive(Clone, Debug, Serialize)]
pub struct RequestLimits {
    /// Bytes of a model.
    pub model: u64,
    /// Bytes of a kernel proof.
    pub proof: u64,
    /// Bytes of an encoding.
    pub opb: u64,
    /// CPU seconds per run.
    pub seconds: u64,
}

pub struct Service {
    pub cake: Arc<Cake>,
    pub limits: RequestLimits,
    /// cake_pb_cp's "Version details" lines.
    pub version: Vec<String>,
}

pub fn router(service: Arc<Service>) -> Router {
    let model = service.limits.model as usize;
    let proof = service.limits.proof as usize;
    Router::new()
        .route("/api/cake/version", get(version))
        .route("/api/cake/encode", post(encode).layer(DefaultBodyLimit::max(model)))
        .route("/api/cake/check", post(check).layer(DefaultBodyLimit::max(model + proof + 64 * 1024)))
        .with_state(service)
}

/// cake_pb_cp's "Version details" lines, from what it prints when run with
/// no arguments. Also shows that the sandbox works.
pub async fn read_version(cake: &Cake) -> Result<Vec<String>, String> {
    let output = cake.run(&[], &[], MIB).await.map_err(|f| describe(&f))?;
    let text = String::from_utf8_lossy(&output.stdout).to_string() + &String::from_utf8_lossy(&output.stderr);
    let details: Vec<String> = text
        .lines()
        .skip_while(|l| !l.starts_with("Version details"))
        .skip(1)
        .take_while(|l| !l.starts_with("Usage"))
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();
    if details.is_empty() {
        return Err(format!("cake_pb_cp printed no version details:\n{}", text.trim()));
    }
    Ok(details)
}

async fn version(State(service): State<Arc<Service>>) -> Json<serde_json::Value> {
    Json(json!({
        "version": service.version,
        "limits": service.limits,
    }))
}

async fn encode(State(service): State<Arc<Service>>, model: Result<Bytes, BytesRejection>) -> Response {
    let model = match model {
        Ok(model) => model,
        Err(e) => return error(e.status(), &e.body_text()),
    };
    if model.is_empty() {
        return error(StatusCode::BAD_REQUEST, "no model: post the .scp as the request body");
    }
    if let Err(message) = input::model(&model) {
        log("encode", model.len(), "not a model");
        return error(StatusCode::BAD_REQUEST, &message);
    }
    let result = service.cake.run(&[("model.scp", &model)], &["model.scp"], service.limits.opb).await;
    let output = match result {
        Ok(output) => output,
        Err(Failure::OutputLimit) => {
            let limit = service.limits.opb;
            log("encode", model.len(), "OPB over the limit");
            return error(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("the encoding is larger than this service's limit ({})", size(limit)),
            );
        }
        Err(failure) => {
            log("encode", model.len(), &describe(&failure));
            return failed(failure);
        }
    };
    let stderr = output.stderr_text();
    if !output.status.success() || !stderr.is_empty() || output.stdout.is_empty() {
        log("encode", model.len(), "rejected");
        let message = if stderr.is_empty() { format!("cake_pb_cp: {}", output.status) } else { stderr };
        return error(StatusCode::UNPROCESSABLE_ENTITY, &message);
    }
    log("encode", model.len(), &format!("{} OPB, {} ms", size(output.stdout.len() as u64), output.elapsed.as_millis()));
    let mut response = output.stdout.into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    response
}

async fn check(State(service): State<Arc<Service>>, mut multipart: Multipart) -> Response {
    let mut model = None;
    let mut proof = None;
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(e) => return error(e.status(), &e.body_text()),
        };
        let name = field.name().unwrap_or_default().to_string();
        let (slot, limit) = match name.as_str() {
            "model" => (&mut model, service.limits.model),
            "proof" => (&mut proof, service.limits.proof),
            _ => return error(StatusCode::BAD_REQUEST, &format!("unexpected field '{name}'")),
        };
        let bytes = match field.bytes().await {
            Ok(bytes) => bytes,
            Err(e) => return error(e.status(), &e.body_text()),
        };
        if bytes.len() as u64 > limit {
            return error(
                StatusCode::PAYLOAD_TOO_LARGE,
                &format!("the {name} is larger than this service's limit ({})", size(limit)),
            );
        }
        *slot = Some(bytes);
    }
    let (Some(model), Some(proof)) = (model, proof) else {
        return error(StatusCode::BAD_REQUEST, "post both fields, 'model' (.scp) and 'proof' (kernel proof)");
    };
    if let Err(message) = input::model(&model).and_then(|()| input::proof(&proof)) {
        log("check", model.len() + proof.len(), "not a model and kernel proof");
        return error(StatusCode::BAD_REQUEST, &message);
    }
    let files = [("model.scp", &model[..]), ("proof.pbp", &proof[..])];
    let output = match service.cake.run(&files, &["model.scp", "proof.pbp"], CHECK_OUTPUT_LIMIT).await {
        Ok(output) => output,
        Err(failure) => {
            log("check", model.len() + proof.len(), &describe(&failure));
            return failed(failure);
        }
    };
    let result = judge(&output);
    log(
        "check",
        model.len() + proof.len(),
        &format!("{}, {} ms", result.verdict.as_deref().unwrap_or("not verified"), output.elapsed.as_millis()),
    );
    Json(json!({
        "verified": result.verdict.is_some(),
        "verdict": result.verdict,
        "output": result.output,
        "model_sha256": sha256(&model),
        "proof_sha256": sha256(&proof),
        "seconds": output.elapsed.as_secs_f64(),
    }))
    .into_response()
}

struct Judgement {
    verdict: Option<String>,
    output: Vec<String>,
}

/// cake_pb_cp exits 0 whether or not the proof checks: the verdict is its
/// `s VERIFIED ...` line, on a run that exited 0.
fn judge(output: &Output) -> Judgement {
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let lines: Vec<String> = stdout.lines().chain(stderr.lines()).map(String::from).collect();
    let verdict = output
        .status
        .success()
        .then(|| stdout.lines().find(|l| l.starts_with("s VERIFIED")).map(String::from))
        .flatten();
    let mut kept: Vec<String> = lines.iter().take(OUTPUT_LINES).cloned().collect();
    kept.extend(lines.iter().skip(OUTPUT_LINES).filter(|l| !l.starts_with("c ")).cloned());
    if !output.status.success() {
        kept.push(format!("cake_pb_cp: {}", output.status));
    }
    Judgement { verdict, output: kept }
}

fn failed(failure: Failure) -> Response {
    let message = describe(&failure);
    match failure {
        Failure::Busy => {
            let mut response = error(StatusCode::SERVICE_UNAVAILABLE, &message);
            response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("10"));
            response
        }
        Failure::TimeLimit => error(StatusCode::GATEWAY_TIMEOUT, &message),
        Failure::OutputLimit => error(StatusCode::UNPROCESSABLE_ENTITY, &message),
        Failure::Killed => error(StatusCode::UNPROCESSABLE_ENTITY, &message),
        Failure::Internal(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "cake_pb_cp could not be run"),
    }
}

pub fn describe(failure: &Failure) -> String {
    match failure {
        Failure::Busy => "the service is busy: try again shortly".into(),
        Failure::TimeLimit => "cake_pb_cp ran past this service's time limit".into(),
        Failure::OutputLimit => "cake_pb_cp printed more than this service's limit".into(),
        Failure::Killed => "cake_pb_cp was stopped: past this service's memory or time limit".into(),
        Failure::Internal(e) => e.clone(),
    }
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn size(bytes: u64) -> String {
    if bytes >= MIB { format!("{} MiB", bytes / MIB) } else { format!("{} KiB", bytes / 1024) }
}

/// One line per request on stderr (the journal): what, how big, outcome.
/// Never the posted contents.
fn log(endpoint: &str, bytes: usize, outcome: &str) {
    eprintln!("{endpoint}: {bytes} bytes in: {outcome}");
}

//! The service's endpoints and limits, against a stand-in for cake_pb_cp
//! (a shell script, run without the sandbox) and, if `$CAKE_PB_CP` names
//! it, the real one on tests/data.
//!
//!     CAKE_PB_CP=<cake_pb_cp> cargo test

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use cake_service::cake::{Cake, Limits, Sandbox};
use cake_service::{RequestLimits, Service, read_version, router};
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;

/// Stands in for cake_pb_cp: a model and maybe a proof, with the CakeML
/// heap and stack sizes in its environment. What it does depends on the
/// model's text.
const FAKE: &str = r#"#!/bin/sh
PATH=/usr/bin:/bin
if [ "$CML_HEAP_SIZE" != 512 ] || [ "$CML_STACK_SIZE" != 128 ]; then
    echo "CakeML: cannot allocate the heap and stack" >&2
    exit 1
fi
if [ $# -eq 0 ]; then
    printf 'CakePB\n\nVersion details:\nfake 1.0\n\n\nUsage: cake_pb_cp <CP file> <optional: PB proof file>\n' >&2
    exit 0
fi
case "$(cat "$1")" in
    "(sleep)") sleep 30 ;;
    "(spin)") while :; do :; done ;;
    "(flood)") yes ;;
    "(bad)") echo "unsupported constraint: frob" >&2 ;;
    "(oom)") kill -9 $$ ;;
    *)
        if [ $# -eq 1 ]; then echo "* the OPB of $(cat "$1")"
        elif grep -q good "$2"; then echo "c checking"; echo "s VERIFIED SATISFIABLE"
        else echo "c Checking failed for top-level proof step starting at line: 2" >&2
        fi ;;
esac
"#;

fn scratch(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The stand-in, written once: rewriting it while another test runs it fails.
fn fake_cake() -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    static PATH: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        let path = scratch("fake").join("cake_pb_cp");
        let partial = path.with_extension("partial");
        std::fs::write(&partial, FAKE).unwrap();
        std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::rename(&partial, &path).unwrap();
        path
    })
    .clone()
}

async fn service(binary: PathBuf, jobs: usize, queue: usize, seconds: u64) -> Router {
    let cake = Cake::new(
        binary,
        Sandbox::None,
        Limits { jobs, queue, seconds, heap_mib: 512, stack_mib: 128 },
    );
    let version = read_version(&cake).await.unwrap();
    router(Arc::new(Service {
        cake,
        limits: RequestLimits { model: 1024, proof: 4096, opb: 64 * 1024, seconds },
        version,
    }))
}

async fn send(app: &Router, request: Request<Body>) -> (StatusCode, Vec<u8>) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    (status, response.into_body().collect().await.unwrap().to_bytes().to_vec())
}

async fn encode(app: &Router, model: &str) -> (StatusCode, Vec<u8>) {
    send(app, Request::post("/api/cake/encode").body(Body::from(model.to_string())).unwrap()).await
}

fn multipart(fields: &[(&str, &[u8])]) -> Request<Body> {
    let mut body = Vec::new();
    for (name, bytes) in fields {
        body.extend_from_slice(
            format!("--XyZ\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{name}\"\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(b"--XyZ--\r\n");
    Request::post("/api/cake/check")
        .header("content-type", "multipart/form-data; boundary=XyZ")
        .body(Body::from(body))
        .unwrap()
}

async fn check(app: &Router, model: &[u8], proof: &[u8]) -> (StatusCode, Value) {
    let (status, body) = send(app, multipart(&[("model", model), ("proof", proof)])).await;
    (status, serde_json::from_slice(&body).unwrap())
}

fn error_of(body: &[u8]) -> String {
    let value: Value = serde_json::from_slice(body).unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(body)));
    value["error"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn version_and_limits() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = send(&app, Request::get("/api/cake/version").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    let value: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(value["version"], serde_json::json!(["fake 1.0"]));
    assert_eq!(value["limits"]["model"], 1024);
    assert_eq!(value["limits"]["proof"], 4096);
}

#[tokio::test]
async fn encodes_a_model() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = encode(&app, "(queens)").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(String::from_utf8(body).unwrap(), "* the OPB of (queens)\n");
}

#[tokio::test]
async fn reports_what_cannot_be_encoded() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = encode(&app, "(bad)").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error_of(&body), "unsupported constraint: frob");
    let (status, body) = encode(&app, "").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{}", error_of(&body));
}

#[tokio::test]
async fn checks_a_proof() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, value) = check(&app, b"(queens)", b"pseudo-Boolean proof version 3.0\ngood").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["verified"], true);
    assert_eq!(value["verdict"], "s VERIFIED SATISFIABLE");
    assert_eq!(value["output"], serde_json::json!(["c checking", "s VERIFIED SATISFIABLE"]));
    assert_eq!(value["model_sha256"], "ffb9495b8976708739b41612934b78ec5bd139634df57438a07ce74b533a30f7");

    let (status, value) = check(&app, b"(queens)", b"pseudo-Boolean proof version 3.0\nbad").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["verified"], false);
    assert!(value["verdict"].is_null());
    assert!(value["output"][0].as_str().unwrap().starts_with("c Checking failed"));
}

#[tokio::test]
async fn rejects_malformed_checks() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = send(&app, multipart(&[("model", b"(queens)")])).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{}", error_of(&body));
    let (status, body) = send(&app, multipart(&[("model", b"(queens)"), ("proof", b"pseudo-Boolean proof version 3.0\ngood"), ("other", b"x")])).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{}", error_of(&body));
}

/// Files that aren't a model or a kernel proof never reach cake_pb_cp.
#[tokio::test]
async fn rejects_what_is_not_a_model_or_proof() {
    let app = service(fake_cake(), 1, 0, 5).await;
    for (model, why) in [
        ("queens", "start with '('"),
        ("(queens", "do not balance"),
        ("(queens) (more)", "after its closing"),
        ("(que\0ens)", "control character"),
        (&format!("{}{}", "(".repeat(40), ")".repeat(40)), "deep"),
    ] {
        let (status, body) = encode(&app, model).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{model:?}");
        assert!(error_of(&body).contains(why), "{model:?}: {}", error_of(&body));
    }
    let (status, body) = send(&app, Request::post("/api/cake/encode").body(Body::from(&b"(a \xff)"[..])).unwrap()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(error_of(&body).contains("UTF-8"));
    let (status, body) = send(&app, multipart(&[("model", b"queens"), ("proof", b"pseudo-Boolean proof version 3.0\ngood")])).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(error_of(&body).contains("model"));
    let (status, body) = send(&app, multipart(&[("model", b"(queens)"), ("proof", b"good proof")])).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(error_of(&body).contains("proof version"));
}

/// A run killed outright (the memory limit's SIGKILL) is reported as such.
#[tokio::test]
async fn reports_killed_runs() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = encode(&app, "(oom)").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(error_of(&body).contains("memory"), "{}", error_of(&body));
}

#[tokio::test]
async fn limits_request_sizes() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = encode(&app, &"x".repeat(2000)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    error_of(&body);
    let (status, body) = send(&app, multipart(&[("model", &[b'x'; 2000]), ("proof", b"pseudo-Boolean proof version 3.0\ngood")])).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(error_of(&body).contains("model"));
    let (status, body) = send(&app, multipart(&[("model", b"(queens)"), ("proof", &[b'x'; 5000])])).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(error_of(&body).contains("proof"));
}

#[tokio::test]
async fn limits_output() {
    let app = service(fake_cake(), 1, 0, 5).await;
    let (status, body) = encode(&app, "(flood)").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(error_of(&body).contains("larger than"));
}

#[tokio::test]
async fn limits_wall_clock_time() {
    let app = service(fake_cake(), 1, 0, 1).await;
    let started = std::time::Instant::now();
    let (status, body) = encode(&app, "(sleep)").await;
    assert_eq!(status, StatusCode::GATEWAY_TIMEOUT, "{}", error_of(&body));
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn limits_cpu_time() {
    let app = service(fake_cake(), 1, 0, 1).await;
    let started = std::time::Instant::now();
    let (status, body) = encode(&app, "(spin)").await;
    assert_eq!(status, StatusCode::GATEWAY_TIMEOUT, "{}", error_of(&body));
    assert!(started.elapsed() < Duration::from_millis(1900), "stopped by the wall clock, not the CPU limit");
}

#[tokio::test]
async fn turns_away_requests_past_the_queue() {
    let app = service(fake_cake(), 1, 0, 2).await;
    let first = tokio::spawn({
        let app = app.clone();
        async move { encode(&app, "(sleep)").await }
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let response = app
        .clone()
        .oneshot(Request::post("/api/cake/encode").body(Body::from("(queens)")).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(response.headers().contains_key("retry-after"));
    assert_eq!(first.await.unwrap().0, StatusCode::GATEWAY_TIMEOUT);
    // The place is free again.
    assert_eq!(encode(&app, "(queens)").await.0, StatusCode::OK);
}

/// The real cake_pb_cp on tests/data: a model and the kernel proof
/// `veripb --elaborate` made of cp-solver's proof for it.
#[tokio::test]
async fn real_cake_pb_cp() {
    let Some(cake) = std::env::var_os("CAKE_PB_CP") else {
        eprintln!("CAKE_PB_CP not set: skipped");
        return;
    };
    let cake = std::path::absolute(cake).unwrap();
    let data = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data");
    let model = std::fs::read(data.join("all_different.scp")).unwrap();
    let core = std::fs::read(data.join("all_different.core.pbp")).unwrap();
    let cake = Cake::new(cake, Sandbox::None, Limits { jobs: 1, queue: 0, seconds: 10, heap_mib: 512, stack_mib: 128 });
    let version = read_version(&cake).await.unwrap();
    assert!(version.iter().any(|l| l.starts_with("CakeML:")), "{version:?}");
    let app = router(Arc::new(Service {
        cake,
        limits: RequestLimits { model: 1 << 20, proof: 1 << 20, opb: 1 << 20, seconds: 10 },
        version,
    }));
    let (status, opb) = send(&app, Request::post("/api/cake/encode").body(Body::from(model.clone())).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(opb).unwrap().contains("@c[d]"));
    let (status, value) = check(&app, &model, &core).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["verdict"], "s VERIFIED COMPLETE ENUMERATION OF 6 SOLUTIONS", "{value}");
    let (_, value) = check(&app, &model, b"pseudo-Boolean proof version 3.0\nf 1 ;\n").await;
    assert_eq!(value["verified"], false, "{value}");
}

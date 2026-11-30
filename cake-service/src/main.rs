//! cake-service: serves the CakePB-CP endpoints (see lib.rs) on a local
//! address, for a web server to proxy `/api/cake/` to.
//!
//! Usage: cake-service --cake <cake_pb_cp> [options]
//!   --listen <addr>        address to serve on (default 127.0.0.1:8090)
//!   --bwrap <path>         bubblewrap binary (default: bwrap on the PATH)
//!   --no-sandbox           run cake_pb_cp without bubblewrap (development only)
//!   --jobs <n>             runs at a time (default 2)
//!   --queue <n>            requests that may wait for a run (default 8)
//!   --model-limit <MiB>    largest model (default 1)
//!   --proof-limit <MiB>    largest kernel proof (default 32)
//!   --opb-limit <MiB>      largest encoding (default 64)
//!   --time-limit <s>       CPU seconds per run; wall-clock twice this (default 60)
//!   --heap <MiB>           CakeML heap per run (default 1024)
//!   --stack <MiB>          CakeML stack per run (default 256)
//!   --web <dir>            also serve <dir> as static files, with the page's
//!                          cross-origin isolation headers (development)
//!   --self-test            run cake_pb_cp once in the sandbox, print its
//!                          version and exit
//!
//! Before serving it runs cake_pb_cp once in the sandbox, and exits if that
//! fails.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use axum::http::{HeaderName, HeaderValue};
use cake_service::cake::{Cake, Limits, Sandbox};
use cake_service::{RequestLimits, Service, read_version, router};
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;

const MIB: u64 = 1024 * 1024;

struct Options {
    cake: Option<PathBuf>,
    listen: SocketAddr,
    bwrap: PathBuf,
    sandbox: bool,
    limits: Limits,
    model_mib: u64,
    proof_mib: u64,
    opb_mib: u64,
    web: Option<PathBuf>,
    self_test: bool,
}

fn parse(mut args: impl Iterator<Item = String>) -> Result<Options, String> {
    let mut o = Options {
        cake: None,
        listen: "127.0.0.1:8090".parse().unwrap(),
        bwrap: "bwrap".into(),
        sandbox: true,
        limits: Limits { jobs: 2, queue: 8, seconds: 60, heap_mib: 1024, stack_mib: 256 },
        model_mib: 1,
        proof_mib: 32,
        opb_mib: 64,
        web: None,
        self_test: false,
    };
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or(format!("{arg} needs a value"));
        let number = |v: String| v.parse::<u64>().map_err(|_| format!("{arg}: not a number: {v}"));
        match arg.as_str() {
            "--cake" => o.cake = Some(value()?.into()),
            "--listen" => o.listen = value()?.parse().map_err(|e| format!("--listen: {e}"))?,
            "--bwrap" => o.bwrap = value()?.into(),
            "--no-sandbox" => o.sandbox = false,
            "--jobs" => o.limits.jobs = number(value()?)?.max(1) as usize,
            "--queue" => o.limits.queue = number(value()?)? as usize,
            "--model-limit" => o.model_mib = number(value()?)?,
            "--proof-limit" => o.proof_mib = number(value()?)?,
            "--opb-limit" => o.opb_mib = number(value()?)?,
            "--time-limit" => o.limits.seconds = number(value()?)?.max(1),
            "--heap" => o.limits.heap_mib = number(value()?)?,
            "--stack" => o.limits.stack_mib = number(value()?)?,
            "--web" => o.web = Some(value()?.into()),
            "--self-test" => o.self_test = true,
            _ => return Err(format!("unknown option: {arg}")),
        }
    }
    Ok(o)
}

#[tokio::main]
async fn main() -> ExitCode {
    let options = match parse(std::env::args().skip(1)) {
        Ok(Options { cake: None, .. }) => Err("--cake <cake_pb_cp> is required".to_string()),
        other => other,
    };
    let options = match options {
        Ok(options) => options,
        Err(e) => {
            eprintln!("cake-service: {e}\nusage: cake-service --cake <cake_pb_cp> [options] (see the source)");
            return ExitCode::from(2);
        }
    };
    let bwrap = |disable_userns| Sandbox::Bwrap { bwrap: options.bwrap.clone(), disable_userns };
    let sandbox = if options.sandbox { bwrap(true) } else { Sandbox::None };
    if !options.sandbox {
        eprintln!("cake-service: --no-sandbox: cake_pb_cp runs unconfined; for development only");
    }
    let binary = std::path::absolute(options.cake.unwrap()).expect("absolute path");
    let mut cake = Cake::new(binary.clone(), sandbox, options.limits.clone());
    let place = if options.sandbox { " in the sandbox" } else { "" };
    let mut version = read_version(&cake).await;
    // Where /proc/sys is read-only (a container), bubblewrap cannot apply
    // --disable-userns; the rest of the sandbox stands, so run without it.
    if options.sandbox && version.as_ref().is_err_and(|e| e.contains("max_user_namespaces")) {
        eprintln!(
            "cake-service: bubblewrap cannot apply --disable-userns here (/proc/sys is read-only, as in a \
             container); cake_pb_cp runs in the sandbox without it"
        );
        cake = Cake::new(binary, bwrap(false), options.limits.clone());
        version = read_version(&cake).await;
    }
    let version = match version {
        Ok(version) => version,
        Err(e) => {
            eprintln!("cake-service: cake_pb_cp did not run{place}: {e}");
            return ExitCode::FAILURE;
        }
    };
    if options.self_test {
        println!("cake_pb_cp ran{place}:\n{}", version.join("\n"));
        return ExitCode::SUCCESS;
    }

    let service = Arc::new(Service {
        cake,
        limits: RequestLimits {
            model: options.model_mib * MIB,
            proof: options.proof_mib * MIB,
            opb: options.opb_mib * MIB,
            seconds: options.limits.seconds,
        },
        version,
    });
    let mut app = router(service);
    if let Some(web) = &options.web {
        let header = |name: &'static str, value: &'static str| {
            SetResponseHeaderLayer::overriding(HeaderName::from_static(name), HeaderValue::from_static(value))
        };
        app = app
            .fallback_service(ServeDir::new(web))
            .layer(header("cross-origin-opener-policy", "same-origin"))
            .layer(header("cross-origin-embedder-policy", "require-corp"))
            .layer(header("cache-control", "no-cache"));
    }
    let listener = match tokio::net::TcpListener::bind(options.listen).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("cake-service: {}: {e}", options.listen);
            return ExitCode::FAILURE;
        }
    };
    eprintln!("cake-service: serving /api/cake/ at http://{}", options.listen);
    let shutdown = async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM");
        tokio::select! {
            _ = term.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
    };
    if let Err(e) = axum::serve(listener, app).with_graceful_shutdown(shutdown).await {
        eprintln!("cake-service: {e}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

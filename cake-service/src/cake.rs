//! Running cake_pb_cp: one run per request, at most `jobs` at a time, each
//! in a fresh directory holding only its input files, inside a bubblewrap
//! sandbox (no network, no other files, a new PID namespace, no further
//! user namespaces) and under resource limits (CPU time, address space,
//! wall-clock time, output size).

use std::io;
use std::os::unix::process::ExitStatusExt;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::Semaphore;

const MIB: u64 = 1024 * 1024;
/// The most stderr kept from a run.
const STDERR_LIMIT: u64 = 64 * 1024;

/// How runs are isolated.
#[derive(Clone, Debug)]
pub enum Sandbox {
    /// Inside bubblewrap, this binary. With `disable_userns`, nothing in the
    /// sandbox can create further user namespaces (`--disable-userns`),
    /// which bubblewrap cannot apply where `/proc/sys` is read-only, as in
    /// a container.
    Bwrap { bwrap: PathBuf, disable_userns: bool },
    /// Directly, as the service's user: for development only.
    None,
}

#[derive(Clone, Debug)]
pub struct Limits {
    /// Runs at a time.
    pub jobs: usize,
    /// Requests that may wait for a run; past this, `Failure::Busy`.
    pub queue: usize,
    /// CPU seconds per run; the wall-clock limit is twice this.
    pub seconds: u64,
    /// CakeML heap and stack, MiB (`CML_HEAP_SIZE`, `CML_STACK_SIZE` in its
    /// environment).
    pub heap_mib: u64,
    pub stack_mib: u64,
}

/// Why a run gave no output to judge.
#[derive(Debug)]
pub enum Failure {
    /// All runs and queue places are taken.
    Busy,
    /// Past the CPU or wall-clock limit.
    TimeLimit,
    /// It printed more than the limit given for its stdout.
    OutputLimit,
    /// Killed outright (SIGKILL): by the memory limit of the service's
    /// cgroup, or at the hard CPU limit.
    Killed,
    /// The sandbox or cake_pb_cp could not be started.
    Internal(String),
}

pub struct Output {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub elapsed: Duration,
}

impl Output {
    /// stderr as text, trimmed.
    pub fn stderr_text(&self) -> String {
        String::from_utf8_lossy(&self.stderr).trim().to_string()
    }
}

pub struct Cake {
    binary: PathBuf,
    sandbox: Sandbox,
    limits: Limits,
    slots: Semaphore,
    /// Requests running or waiting.
    admitted: AtomicUsize,
}

/// Holds a place among the admitted requests until dropped.
struct Admission<'a>(&'a AtomicUsize);

impl Drop for Admission<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Cake {
    pub fn new(binary: PathBuf, sandbox: Sandbox, limits: Limits) -> Arc<Self> {
        Arc::new(Cake {
            binary,
            sandbox,
            slots: Semaphore::new(limits.jobs),
            limits,
            admitted: AtomicUsize::new(0),
        })
    }

    pub fn limits(&self) -> &Limits {
        &self.limits
    }

    /// Runs `cake_pb_cp <args>` in a directory holding `files` (name,
    /// contents), keeping at most `stdout_limit` bytes of its stdout.
    pub async fn run(
        &self,
        files: &[(&str, &[u8])],
        args: &[&str],
        stdout_limit: u64,
    ) -> Result<Output, Failure> {
        if self.admitted.fetch_add(1, Ordering::SeqCst) >= self.limits.jobs + self.limits.queue {
            self.admitted.fetch_sub(1, Ordering::SeqCst);
            return Err(Failure::Busy);
        }
        let _admission = Admission(&self.admitted);
        let _slot = self.slots.acquire().await.map_err(|e| Failure::Internal(e.to_string()))?;

        let dir = tempfile::Builder::new()
            .prefix("cake-")
            .tempdir()
            .map_err(|e| Failure::Internal(format!("job directory: {e}")))?;
        for (name, contents) in files {
            std::fs::write(dir.path().join(name), contents)
                .map_err(|e| Failure::Internal(format!("job file: {e}")))?;
        }
        let heap = self.limits.heap_mib.to_string();
        let stack = self.limits.stack_mib.to_string();
        let mut command = match &self.sandbox {
            Sandbox::Bwrap { bwrap, disable_userns } => {
                let mut c = Command::new(bwrap);
                c.args(["--unshare-all", "--unshare-user"])
                    .args(if *disable_userns { &["--disable-userns"][..] } else { &[] })
                    .args(["--die-with-parent", "--new-session", "--clearenv"])
                    .args(["--setenv", "CML_HEAP_SIZE", &heap, "--setenv", "CML_STACK_SIZE", &stack])
                    .args(["--cap-drop", "ALL", "--proc", "/proc", "--dev", "/dev"])
                    .arg("--ro-bind")
                    .arg(&self.binary)
                    .arg("/cake_pb_cp")
                    .arg("--ro-bind")
                    .arg(dir.path())
                    .arg("/job")
                    .args(["--remount-ro", "/", "--chdir", "/job", "/cake_pb_cp"]);
                c
            }
            Sandbox::None => {
                let mut c = Command::new(&self.binary);
                c.current_dir(dir.path())
                    .env_clear()
                    .env("CML_HEAP_SIZE", &heap)
                    .env("CML_STACK_SIZE", &stack);
                c
            }
        };
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let cpu = self.limits.seconds;
        // macOS cannot lower the address-space limit (EINVAL), so there
        // only CakeML's own heap and stack sizes bound the memory used.
        let address_space = cfg!(target_os = "linux")
            .then(|| (self.limits.heap_mib + self.limits.stack_mib + 256) * MIB);
        // SAFETY: only async-signal-safe calls (setrlimit) between fork and exec.
        unsafe {
            command.pre_exec(move || {
                limit(libc::RLIMIT_CPU, cpu, cpu + 1)?;
                if let Some(bytes) = address_space {
                    limit(libc::RLIMIT_AS, bytes, bytes)?;
                }
                limit(libc::RLIMIT_CORE, 0, 0)?;
                limit(libc::RLIMIT_FSIZE, MIB, MIB)?;
                limit(libc::RLIMIT_NOFILE, 64, 64)?;
                Ok(())
            });
        }

        let started = Instant::now();
        let mut child = command
            .spawn()
            .map_err(|e| Failure::Internal(format!("starting {}: {e}", program(&command))))?;
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        // Each pipe is closed once its limit is read, so a run printing more
        // gets SIGPIPE instead of blocking.
        let run = async {
            let (stdout, stderr) =
                tokio::join!(read_to_limit(stdout, stdout_limit + 1), read_to_limit(stderr, STDERR_LIMIT));
            let status = child.wait().await;
            (stdout, stderr, status)
        };
        let wall = Duration::from_secs(2 * self.limits.seconds);
        let Ok((stdout, stderr, status)) = tokio::time::timeout(wall, run).await else {
            return Err(Failure::TimeLimit);
        };
        let stdout = stdout.map_err(|e| Failure::Internal(format!("reading stdout: {e}")))?;
        let stderr = stderr.map_err(|e| Failure::Internal(format!("reading stderr: {e}")))?;
        let status = status.map_err(|e| Failure::Internal(format!("waiting: {e}")))?;
        if stdout.len() as u64 > stdout_limit {
            return Err(Failure::OutputLimit);
        }
        match killed_by(&status) {
            Some(libc::SIGXCPU) => return Err(Failure::TimeLimit),
            Some(_) => return Err(Failure::Killed),
            None => {}
        }
        Ok(Output { status, stdout, stderr, elapsed: started.elapsed() })
    }
}

fn program(command: &Command) -> String {
    command.as_std().get_program().to_string_lossy().into_owned()
}

/// The limit signal that ended the run, if one did: SIGXCPU at the soft CPU
/// limit, SIGKILL from the memory limit or at the hard CPU limit. bubblewrap
/// exits with 128 + the signal that killed its child.
fn killed_by(status: &ExitStatus) -> Option<i32> {
    let signal = status.signal().or_else(|| status.code().filter(|&c| c > 128).map(|c| c - 128));
    signal.filter(|s| [libc::SIGXCPU, libc::SIGKILL].contains(s))
}

#[cfg(target_os = "linux")]
type Resource = libc::__rlimit_resource_t;
#[cfg(not(target_os = "linux"))]
type Resource = libc::c_int;

fn limit(resource: Resource, soft: u64, hard: u64) -> io::Result<()> {
    let rlimit = libc::rlimit { rlim_cur: soft, rlim_max: hard };
    // SAFETY: setrlimit reads the struct passed by pointer.
    if unsafe { libc::setrlimit(resource, &rlimit) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

async fn read_to_limit(source: impl tokio::io::AsyncRead + Unpin, limit: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    source.take(limit).read_to_end(&mut bytes).await?;
    Ok(bytes)
}

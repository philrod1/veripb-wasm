# veripb-wasm

WebAssembly builds of veripb, veripb-repl and cp-solver, and a browser page
that runs them: write a constraint model, solve it with a proof, and check
the proof. An optional server-side service, `cake-service/`, adds
certification by CakePB-CP, the formally verified checker. The upstream
sources are pinned git submodules and are not modified. Local changes are
kept as patch series and applied into `work/`.

| Target | What |
|---|---|
| `wasm32-unknown-unknown` | veripb library (browser), veripb-repl core without the TUI |
| `wasm32-wasip1` | veripb command-line binary, run under a WASI runtime; veripb-repl's line interface as a WASI reactor (`web-repl`, the page's Verify tab); cp-solver's `cps` command-line binary (the Solve tab: solving, and `--check` for its diagnostics) |

## Layout

| Path | Contents |
|---|---|
| `upstream/veripb` | submodule: `https://gitlab.com/MIAOresearch/software/VeriPB.git`, branch `main` |
| `upstream/veripb-repl` | submodule: `https://github.com/philrod1/veripb-repl.git`, branch `dev` |
| `upstream/crossterm` | submodule: `https://github.com/crossterm-rs/crossterm.git`, tag `0.29` (the crates.io 0.29.0 release) |
| `upstream/cp-solver` | submodule: `https://github.com/philrod1/cp-solver.git`, branch `main`: the cp-solver of release builds, built as it is, with no patches and no `work/` tree (test builds use `dev`: `work/cp-solver-dev`); its `lib/` holds CakePB-CP's generated assembly, from which `build-cake.sh` builds `cake_pb_cp` |
| `patches/<name>/` | local changes, one `git format-patch` file per change, applied in name order |
| `scripts/prepare.sh` | creates the trees in `work/` (table below) |
| `scripts/refresh-patches.sh` | regenerates a patch series from the commits in a `work/` tree |
| `work/` | generated, not tracked: the patched trees that cargo builds |
| `veripb-wasm/` | wrapper crate for the veripb library; enables `getrandom`'s `wasm_js` backend |
| `repl-core/` | wrapper crate for the veripb-repl core; enables `getrandom`'s `wasm_js` backend |
| `wasi-run/` | Node.js `node:wasi` runners for the WASI binary and WASI test binaries |
| `bigint-probe/` | prints `malachite-bigint` and `i128` results, for diffing native against wasm |
| `web-repl/` | veripb-repl's line interface as a `wasm32-wasip1` reactor, built against `work/veripb-repl-tui` and `work/crossterm`: `vr_init`, `vr_line`, `vr_alloc`, `vr_free`; JSON views `vr_state` (a session summary; `vr_state_quick` without the database), `vr_view` (a window of a pane's rows, filtered; `src/views.rs`), `vr_find` (one constraint by label or ID), `vr_preserved`, `vr_explain` (`:explain <n>`'s checker output, and the plain-English explanation from veripb-repl's `teach`, as JSON by `src/teach.rs`), `vr_extras` (`:check` and `:objective` output, bounds), `vr_complete` (the TUI's completer), `vr_themes` (the TUI's palettes), `vr_commands`, `vr_glossary` (veripb-repl's `teach::glossary`), `vr_line_ids` (the constraint IDs checked proof lines in a range derived, from one streamed trace; `src/trace.rs`), `vr_buffer_edit` (one undoable proof-line edit), plus `vr_toggle_breakpoint` and `vr_result_ptr` |
| `web/` | browser page: Solve, Verify and Certify tabs, cps and veripb in Web Workers |
| `scripts/build-web.sh` | builds `web/pkg/` (generated, not tracked) |
| `scripts/serve.py` | serves `web/` locally |
| `cake-service/` | the CakePB-CP service: an HTTP service (Rust) that runs `cake_pb_cp` in a sandbox, behind `/api/cake/`; its systemd unit, nginx configuration and AppArmor profile |
| `scripts/build-cake.sh` | builds `cake_pb_cp` and `cake-service` into `work/cake/bin/` |
| `scripts/deploy-cake.sh` | installs the CakePB-CP service on a web server (systemd, nginx) |
| `scripts/check-cake.sh` | checks a running CakePB-CP service from outside, directly or through nginx |
| `scripts/run-local.sh` | builds everything and serves the page with the CakePB-CP service, for local testing |

Trees in `work/`:

| Tree | Upstream | Patches | Used by |
|---|---|---|---|
| `veripb` | `upstream/veripb` | `patches/veripb/` | all builds |
| `veripb-repl` | `upstream/veripb-repl` | `patches/veripb-repl/`, then TUI stripped | `repl-core` |
| `veripb-repl-tui` | `upstream/veripb-repl` | `patches/veripb-repl/`, TUI kept | `web-repl` |
| `crossterm` | `upstream/crossterm` | `patches/crossterm/` | `web-repl` (`[patch.crates-io]`; veripb-repl-tui depends on it) |
| `cp-solver-dev` | cp-solver's `dev` branch, its newest commit (fetched by `build-web.sh`, not `prepare.sh`) | none | test builds of `pkg/cps.wasm` |
| `cakeml` | CakeML (`https://github.com/CakeML/cakeml.git`) at the commit in `build-cake.sh`, the one cp-solver's `lib/` assembly was built with: only `basis/basis_ffi.c` (fetched by `build-cake.sh`) | none | `work/cake/bin/cake_pb_cp` |

## Local changes

`patches/veripb/`:

| Patch | Change |
|---|---|
| `0001-parser-keep-pol-integers-as-i64` | Pol integer tokens hold an `i64`, not an `isize`. With `isize`, operands of 2^31 or more are truncated on 32-bit targets. |
| `0002-parser-make-zstd-and-xz-support-optional` | `zstd` and `xz2` (C code) are behind the default feature `native-compression`. Without it, `.zst` and `.xz` inputs return an "unsupported" error. |
| `0003-bin-use-mimalloc-on-native-targets-only` | `mimalloc` (C code) is used on non-wasm targets only. |

`work/veripb-repl` also gets a commit `local: strip TUI` made by
`prepare.sh`, after `patches/veripb-repl/`. It removes `src/tui`,
`src/main.rs`, `pub mod tui;`, the `crossterm` dependency, `[[bin]]` and
`[dev-dependencies]`. Patches for `patches/veripb-repl/` are made in
`work/veripb-repl-tui`, which has the full source.

`patches/veripb-repl/`:

| Patch | Change |
|---|---|
| `0001-checker-run-veripb-through-a-host-import-on-WASI` | On `target_os = "wasi"`, `checker::invoke::run_veripb` calls the host import `veripb_host.run_veripb` instead of spawning `veripb`; veripb's stdout and stderr are read from `/.tmp/.veripb-stdout` and `/.tmp/.veripb-stderr`. A watched file and its size limit (as for `:explain`'s elaboration, 256 MiB) go to the host, which stops veripb once the file passes the limit. |
| `0002-Make-completion-themes-and-mode-vocabularies-public` | Visibility only: `tui::complete` and `tui::theme` become `pub mod`; `formula::MODE_VOCABULARY`, `debug::MODE_VOCABULARY` and `edit::READONLY_DURING_EDIT` become `pub`. |
| `0003-Make-the-session-s-undo-points-public` | Visibility only: `Session::begin_undo_point` and `Session::end_undo_point` become `pub`, so a frontend can record buffer edits as one undoable action. |
| `0004-Make-the-session-s-formula-temp-file-public` | Visibility only: `Session::formula_temp_file` becomes `pub`, for a traced run of the checked lines (`web-repl/src/trace.rs`). |
| `0005-Make-explain-s-parts-public` | Visibility only: `commands::explain::target`, `print_checker` and `print_rejection` become `pub`, so the explain modal's Checker view shows the checker's account without the plain-English part. |

`patches/crossterm/`:

| Patch | Change |
|---|---|
| `0001-Share-the-unix-input-parser-and-internal-events-with` | The ANSI input parser, its internal events and filters, `cursor::position` and the `KeyModifiers::CONTROL` display arm build on `any(unix, target_os = "wasi")`. |
| `0002-Add-a-WASI-backend` | On `target_os = "wasi"`, the terminal comes from the host imports `crossterm_host.terminal_size()` and `crossterm_host.read_input(buf, len, timeout_ms)` (bytes, 0 on timeout, -2 after a resize). Input bytes go through the unix parser; raw mode is a flag only. |

In each `work/<tree>`, the tag `patch-base` marks the commit the patch series
applies to.

## Requirements

- `rustup target add wasm32-unknown-unknown wasm32-wasip1`
- Node.js 22 or later
- A git identity (`user.name`, `user.email`) in this repo's config. It is
  copied to `work/<name>` and used for local commits.

## Build

```
git submodule update --init
scripts/prepare.sh

export CARGO_TARGET_DIR=~/.cache/veripb-wasm-target
(cd veripb-wasm && cargo build --release --target wasm32-unknown-unknown)
(cd work/veripb && cargo build --release --bin veripb --no-default-features --target wasm32-wasip1)
(cd upstream/cp-solver && cargo build --release -p cli --bin cps --target wasm32-wasip1)   # main; build-web.sh uses dev
(cd repl-core && cargo check --target wasm32-unknown-unknown)
```

The WASI binaries are `$CARGO_TARGET_DIR/wasm32-wasip1/release/veripb.wasm`
and `cps.wasm` beside it.

## Update an upstream

```
git submodule update --remote upstream/veripb
scripts/prepare.sh veripb
```

- **A patch fails to apply:** `prepare.sh` stops with `git am` in progress
  in `work/veripb`. Resolve it there, run `git am --continue`, then apply
  the remaining patches with `git am --3way <patch>`.
- **Upstream already contains a change:** `git am` reports the patch as
  empty or already applied. Run `git am --skip` and delete that patch file.

Then:

```
scripts/refresh-patches.sh veripb
# build and run the checks below
git add upstream/veripb patches/veripb
git commit
```

## Add or change a local fix

1. Run `scripts/prepare.sh <tree>`. For veripb-repl patches the tree is
   `veripb-repl-tui`.
2. Commit the change in `work/<tree>`. To change an existing patch, use
   `git rebase -i patch-base` there. If git reports local changes that are
   not there (bind mounts), run `git update-index --refresh` and retry.
3. Run `scripts/refresh-patches.sh <tree>`. It refuses to run while a
   `git am` or rebase is in progress.
4. Commit `patches/<name>/`, then run `scripts/prepare.sh` again so
   `work/veripb-repl` picks up veripb-repl changes.

`refresh-patches.sh` writes no commit hashes or git version, so unchanged
commits produce unchanged patch files.

## Run

```
W=$CARGO_TARGET_DIR/wasm32-wasip1/release/veripb.wasm

# One proof; <dir> is mounted at /work
node --no-warnings wasi-run/run.mjs $W <dir> -- /work/foo.opb /work/foo.pbp --dump-database /work/foo.db

# A list of "opb pbp [outopb]" lines from stdin, paths relative to <root>;
# output goes to <outdir>/<n>.out, and stdout gets "<n> <exit code> <ms> <pbp>" per line
node --no-warnings wasi-run/batch.mjs $W <root> <outdir> <first n> < list.txt

# A test binary built with cargo test --no-run --target wasm32-wasip1
node --no-warnings wasi-run/runtest.mjs <test.wasm> --test-threads=1
```

Keep each `batch.mjs` run to about 30 lines (use `split -l 30`). Larger
batches crash Node.

## Browser version

`web/` runs cp-solver and veripb-repl in the browser. Nothing runs on a
server, except Certify where the server has the CakePB-CP service
([below](#cakepb-cp-service)); files live in an in-memory filesystem in the
tab and are lost on reload.

Three tabs, chosen in the header or with `?mode=solver` (or `solve`),
`?mode=verify` or `?mode=certify` in the URL (the last choice is
remembered; Solve by default):

| Tab | What |
|---|---|
| Solve | edit a constraint model (`.scp`) and solve it with cp-solver, which writes an OPB formula and a VeriPB proof |
| Verify | veripb-repl's enhanced mode: browser-native panes driven by session data |
| Certify | certify a proof with CakePB-CP, the verified checker, and compare CakePB-CP's encoding and kernel proof with cps's |

All tabs stay open while hidden: switching keeps the model, the results,
the proof session and the comparison.

If the REPL crashes (for example, out of WebAssembly memory on a very
large proof) or after `:quit`, the page offers **Restart the
REPL**: a new REPL in the same worker, on the same files (the proof session
is lost). web-repl's session count starts above the previous REPL's
(`vr_session_base`), so nothing the page cached for the old REPL is taken
for the new one's.

Leaving the page loses the session (files exist only in the tab), so
Backspace outside a text field does nothing, a horizontal trackpad swipe
does not go back (`overscroll-behavior-x`), and while there are files (or an
edited model not saved) the browser asks before leaving or reloading.

Resource usage (the gauge at the right of the header, either tab; the REPL's figures):
- **Memory:** the REPL's WebAssembly memory and the last veripb run's, each
  against the 4 GiB limit; the largest veripb run; the files; the page's
  JavaScript heap and the device memory, where the browser reports them.
- **Time:** commands and veripb runs, in all and the latest (elapsed times:
  browsers do not report CPU use), and the number of cores.
- **Files:** each file's size, and veripb's temporary files.

Refreshed every 2 s while open. A busy REPL cannot answer; the modal then
shows **Working now** (every second): the command or pane update and how
long it has run, the veripb run in progress with its memory and output, and
the REPL's memory, from the usage veripb's runs report as they go
(`onUsage` in `host.js`); the other figures are from before.
`web/resources.js`, fed by the worker's `resources` message
(`repl-worker.js`).

Files panel (left; "Files" in the header hides and shows it, remembered):
- **Load demo files:** copies veripb-repl's `demos/files` into `/`.
- **Load example files:** copies veripb-repl's `examples` into `/`.
- **Upload:** adds local files.
- **Badges:** M marks a model (`.scp`), F a formula (`.opb`), P a proof (`.pbp`). Hover a name for its size.
- **Use a file:** double-click its name (or focus it and press Enter) to open
  a model in the Solve tab, or, in the Verify tab, to run
  `:load <name>` for a formula or `:source <name>` for a proof, as if typed
  at the prompt.
- **Download:** ↓ next to a file.
- **Delete:** × next to a file, after a confirmation.
- **Drag and drop:** files dropped anywhere on the page are added (base
  names only).
- **Size limits:** files are read whole into the tab's memory, and the REPL
  has 4 GiB of WebAssembly memory. A file over 2 GiB is refused, one over
  512 MiB is added with a warning that loading or verifying it may run out
  of memory (a 220 MB proof took the REPL to about 1.1 GiB), and a file the
  browser cannot read is reported in Output.

```
scripts/prepare.sh
scripts/build-web.sh [--release]       # cp-solver: dev's newest commit; with --release, upstream/cp-solver (main)
scripts/serve.py [port] [address]      # default 8000 127.0.0.1; then open http://localhost:8000
scripts/deploy.sh [--web-only] [dir]   # on a web server: submodules, prepare, build --release, copy web/ to dir (default /var/www/html), then the CakePB-CP service
scripts/update-upstream.sh <veripb|veripb-repl|crossterm|cp-solver> [ref]   # move a submodule to its branch head (or ref), re-apply patches, build --release, test; stops before committing
```

cp-solver differs between test and release builds:
- **Release** (`build-web.sh --release`, as `deploy.sh` and
  `update-upstream.sh` run it): the `upstream/cp-solver` submodule's
  commit, which follows cp-solver's `main` branch. Move it with
  `scripts/update-upstream.sh cp-solver`.
- **Test** (`build-web.sh`): the newest commit of cp-solver's `dev` branch,
  fetched on each build into `work/cp-solver-dev`. If the fetch fails
  (offline), the commit already there is built, with a warning.

`web/pkg/build.json` records which (`{"cpSolver": {"branch", "commit",
"url"}}`), and the Solve tab shows it at the right of its model bar
(`cp-solver main · a0b9a6f`, a link to the commit; a dev build in amber).
Should the release's cps lack an option the page uses, that feature is left
out: without `--check` there is no Problems list, without `--constraints`
no kind completion or signatures.

`serve.py` sends `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp` and `Cache-Control: no-cache`.
Serve from the host if the container publishes no ports: `web/` is part of
the bind-mounted repo.

Solve tab:
- **Model bar:** the model's name (• once edited and not saved); **From
  files…** opens a model in the files panel; **Examples…** opens one of
  cp-solver's `examples` (adding it to the files panel); **New** starts from
  a small model; **Open…** opens a local `.scp` (adding it to the files
  panel); **Save** (Ctrl+S) and **Save as…** write the model to the files
  panel; **Download** saves it to this computer. Opening another model asks
  before discarding changes.
- **Editor** (`modes/scp-editor.js`):
  - **Highlighting** by position, as cp-solver reads the file
    (`modes/scp-syntax.js`): section heads, variables (where declared and
    after), constraint names and kinds, integers, and parentheses, with a
    `)` that closes nothing marked. Models over 256 KiB are shown plain.
  - **Problems:** once typing pauses (0.3 s), cp-solver's own checker
    (`cps --check --json`) reads the model and lists
    every problem below the editor: its line and column, what kind
    (`syntax`, `error`, or `not supported yet`) and cp-solver's message. Each
    is underlined on its first line and its line number is marked; click
    one (or Enter) to select its text. A model with none shows "No problems:
    cp-solver accepts this model".
  - **Brackets:** the bracket next to the caret and its partner are
    shaded. Typing `(` before whitespace, a `)` or the end adds the `)`;
    typing `)` there steps over it, and Backspace between the two deletes
    both.
  - **Completion:** typing offers what starts with what is typed;
    Ctrl+Space offers everything that fits there. ↑/↓ choose, Enter or Tab
    inserts, Esc closes.
    - Where a constraint's kind goes: the kinds cps accepts (`cps
      --constraints --json`), with their arguments, and for the one chosen
      what it says and an example. A kind is inserted with a space after it.
    - Where a variable can stand (a constraint's arguments, an objective):
      the model's variables, with their bounds.
  - **Signature:** inside a constraint, the line below the editor shows its
    kind, its arguments and what it says (hover for an example).
  - **Keys:** Tab inserts two spaces; after Esc, Tab moves the focus on.
    Ctrl+Enter (⌘+Enter) solves.
- **Solve:** runs `cps <stem>.scp --proof <stem>` (cp-solver's
  command-line binary, `pkg/cps.wasm`) on the editor's text, in a Web Worker
  of its own, so the REPL stays usable meanwhile. The model's file name
  gives the stem (`untitled` until saved).
  - **Result:** what cps printed, as it prints it (in each `name=value`,
    the name and value coloured apart): one line per solution (for an
    optimisation problem, each better one as it is found), then its answer
    (`SATISFIABLE`, `UNSATISFIABLE`, `N solutions`, `OPTIMUM <value>`), which
    the pane title shows with the time taken. The list draws only the lines
    on screen; the filter box shows only the lines containing its text.
    Past 200,000 lines the rest are counted, not kept, and the last is
    shown.
  - **Errors:** what cps reports when it cannot solve the model (each
    problem as `path:line:column: kind: message`) above the list, in red.
  - **Files:** on success, `<stem>.opb` and `<stem>.pbp` are added to the
    files panel, replacing any of the same name.
- **Stop:** ends a solve that is still running. The lines printed so far
  stay; no files are added.
- **Verify ▸:** once the model in the editor has been solved, shows the
  Verify tab and runs `:instance <stem>` there, which loads `<stem>.opb`
  and sources `<stem>.pbp`. Editing the model disables it until the next
  solve. If the REPL is busy, Output says so and nothing is run.
- **Certify ▸:** with the same condition, shows the Certify tab on the
  model's stem.

Output and command line (Verify tab):
- **Input:** one line per Enter. Up and Down step through command history.
- **Paths:** relative paths resolve against `/`, for example
  `:instance two-of-three`.
- **veripb output:** lines that veripb printed during the command (its
  version banner, traces, raw errors) are grouped into "veripb output · N
  lines" blocks that open and close on click. A block starts closed when it
  has more than 20 lines. For `:check`, `:show`, `:explain`, `:list`,
  `:objective`, `:preserved` and `:help` (or an unambiguous prefix of one),
  veripb's lines are shown in full and not grouped. veripb's status lines
  (`s VERIFIED …`) and all of the REPL's own lines are never grouped. A line
  counts as veripb output when it matches, exactly, a line of the stdout or
  stderr of a veripb run made during that command. A block is drawn only
  while open; one of more than 2000 lines scrolls as a virtual list, only
  the lines on screen in the DOM.
- **Progress:** while a command runs (after half a second), the command line
  shows it with the time so far, the veripb run if more than one, and the
  proof line veripb has read up to ("of N" and a
  percentage), updated about ten times a second. It comes from veripb's
  reads of the proof file, so every run reports it, `:check`'s too.
- **`:check` and `:objective`:** asked again before the session changes (the
  formula, the proof or its checked prefix), they show the output they gave
  last time rather than running veripb again; `:check` is kept per
  conclusion. The header then shows 0 veripb runs.
- **Bare `:check` and bare `:save`** try the proof's intended conclusion first (the one the sourced proof file closes with, or `:conclusion`'s), then veripb-repl's own candidates.
- **Timing:** the header shows the last command's duration and veripb run
  count.

Verify tab (enhanced mode):
- **Panes:** Formula | Database | Proof on top; Output, Transcript,
  Preserved and Extras tabs and the command line below. Each top pane draws
  only the rows on screen plus a screen either side, fetched from the REPL
  as you scroll, so proofs of a million lines and more stay responsive.
  After a command or an edit the panes update in two steps: at once from a
  summary without the database (`vr_state_quick`), then the Database pane,
  which may need the REPL to replay the proof to rebuild its database; while
  it does, that pane is dimmed under "Updating the Database pane", with the
  time and the proof line reached. During `:verify` the proof lines veripb
  has certainly accepted show as checked as it goes (a dimmer ✓, "checked
  (verifying…)"), before the REPL's own statuses arrive.
- **Filters:** each top pane has a filter box. A number matches that id
  (Formula, Database) or proof line; other text matches a case-insensitive
  substring of the row, labels included. The pane title shows "m of n"
  while filtering. Drag the splitters to resize
  (double-click resets); sizes and the open tab are remembered.
- **Zoom:** as in the TUI, each pane header (and the tab bar, for the bottom
  area) has ▭ and ⛶ buttons. A top pane's ▭ gives it the whole top row and ⛶
  also shrinks the bottom area; the bottom area's ▭ squeezes the panes above
  and ⛶ hides them. Click the pressed button again, or press Esc, to
  restore. A zoomed layout follows `:edit` to Proof and `:formula` to Formula.
- **Formula:** each line with its constraint ids; `@labels` and variables
  highlighted; objective and `preserved:` lines on top.
- **Database:** the checked prefix's constraints with labels; a grey bar
  marks core constraints, a blue bar derived ones. The filter matches an id,
  label or text (see Filters); the core/derived boxes hide either kind. During `:debug`,
  the constraints derived by the last step are highlighted.
- **Proof:** ✓ checked, ○ unchecked, ✗ rejected (hover the ✗ for the
  message). Click the gutter to toggle a breakpoint. Click a line to put
  `:edit <n>` in the command line (it is not run). In the REPL's own edit
  mode (`:deassert`), the input starts with the text of the line being
  edited (the REPL's `Line <n>:` echo), to change in place.
- **Vim-style editing** (the TUI's key set, `modes/vim.js`): double-click a
  proof line, or run `:edit [<n>]` (default: the last line) or `:insert
  <n>`, to edit the Proof pane in place; the pane title shows `-- NORMAL --`
  or `-- INSERT --`.
  - Normal: `h`/`l`/←/→ and `j`/`k`/↑/↓ move, Ctrl/Alt+←/→ by word; `i`/`a`
    insert at/after the cursor, `o`/`O` open a line below/above; `x` deletes
    a character, `dd` the line; `b` toggles a breakpoint; `:` goes to the
    prompt; Esc leaves. A click moves the cursor; double-click another line
    to move there.
  - Insert: type to edit the line; Enter splits it; Backspace at its start
    joins it to the line above, Delete at its end pulls up the line below
    (not in the TUI); ↑/↓, and ←/→ at either end, move to the neighbouring
    line; Esc returns to Normal.
  - Insert mode holds edited lines (marked in the pane, italic) and commits
    them on Esc, or before a split or join: moving between lines commits
    nothing, and a line edited back to what it was is not committed at all.
  - Each commit (`x`, `dd`, `o`/`O`, Enter, a join, and each changed line on
    Esc) is one `:undo` action and marks the line and those after it
    unchecked, as in the TUI (`vr_buffer_edit`), except that retyping a `%`
    comment or blank line as one keeps every line checked. Hover a line for "explain": a modal
  for that line, which leaves Output untouched (Copy; Esc, Close or a click
  outside closes it). `:explain` typed at the prompt prints to Output as usual.
- **Explain modal:** for a checked `rup`, `pol`, `red`, `a`, `setlvl` or `wiplvl` line, "Plain
  English" explains the rule and then the line step by step, written for
  students: for `rup`, the forced values that lead to the contradiction;
  for `pol`, each cutting-planes operation and why it is sound; for `red`,
  the witness and each proof goal with how it was proved; for `a`, what an
  unchecked assertion means; for `setlvl`, the level before it and the
  `wiplvl` that deletes it; for `wiplvl`, the `setlvl` lines it covers and
  the constraints it deleted (the database before and after the line, two
  veripb runs). The text comes from veripb-repl's `teach`; its links open
  a Glossary entry, show a constraint, or explain another line. "Checker"
  shows the checker's part of `:explain <n>`'s output. The
  choice is remembered. Other rules, rejected lines and implication syntax
  (`==>`, `<==`) show the checker view only.
- **Command buttons** above the prompt: Verify, Check, Undo and Debug at the
  `pbp>` prompt (with a formula loaded); in `:debug` mode, Step, Back,
  Continue and Done instead. Each runs its command as if typed (echoed, in
  history and the transcript), only while the REPL is idle; tooltips are the
  commands' usage and summary from veripb-repl (`help::COMMANDS`,
  `debug::MODE_VOCABULARY`, sent by `vr_commands`).
- **Certify ▸:** at the right of the command buttons, outside `:debug` mode;
  with a formula loaded, shows the Certify tab on its stem (`x` for
  `x.opb` or `x.cake.opb`).
- **Statistics:** click a pane's title (or focus it and press Enter):
  - **Proof:** lines by rule as a donut (the five most frequent, the rest
    as "other"; hover a slice or legend row for its share), and every rule
    with its count, share and how many are checked; rule names open the
    Glossary.
  - **Database:** core and derived, and from the formula and from the
    proof, as bars.
  - **Formula:** counts of constraints, variables, lines and labels, the
    objective's terms and the preserved set.

  The Formula and Database statistics also count constraints by kind
  (clause, cardinality, general, equality, implication, trivial,
  contradiction) and give the terms per constraint and the largest
  coefficient, and each pane's size in bytes with its longest line or
  constraint. The counts come from veripb-repl's `stats`, through
  `vr_pane_stats` (`web-repl/src/stats.rs`);
  the Database's need its rows, as the pane does.
- **Jumps:** click a Formula or Proof line's number to scroll the Database
  pane to the constraints it gave rise to (they flash); click a Database
  row's ID to scroll to the formula line or proof line it came from. The
  pane jumped to is unzoomed and unfiltered if need be. A proof line's
  constraints need a traced replay of the checked proof the first time after
  it changes (the page says "Finding line n's constraints…"); after that,
  jumps are instant. A line not checked yet, or whose constraints were
  deleted, says so.
- **Constraint refs:** labels (`@name`) and constraint IDs in the Formula
  and Proof panes, the explain modal's line and its plain-English text are
  dotted-underlined. Hover one to see the constraint (ID, core or derived,
  labels, text). Click one to scroll the Database pane to it, which unzooms
  and clears a filter that hides it; in the Proof pane, where a click
  edits the line, use Ctrl+click (⌘+click on a Mac). IDs are recognised where a rule takes
  them (`modes/refs.js`): `pol` operands (not the scalar before `*`, `d`,
  `c`, `m`, `n`), the hints after `:` of `rup`, `ia`, `i`, `e`,
  `conclusion` and `qed`, `del`/`delc`/`deld`/`core id …`, and
  `proofgoal <n>`. A negative ID is relative (`-1`: the newest constraint
  at that point) and is described, not resolved.
- **Links** (in the tab bar: off, hovered row or all; remembered, off by
  default): a curve from each formula line and each checked proof line to
  the Database rows it created, while they are still there. "Hovered row"
  draws only the curves of the row under the pointer, in any of the three
  panes. The gutters between the top panes widen to
  carry them. A curve to a row scrolled out of view is dashed to the pane's
  edge; hovering a row highlights its curves. The proof lines' IDs come from
  `vr_line_ids`, one traced veripb run per change to the checked proof,
  only while links are on.
- **Debug keys:** in `:debug` mode, as in the TUI, Shift+↓ runs `:step`,
  Shift+↑ `:back` and Esc `:done`; the typed text stays. While stepping,
  the Proof pane updates after each command and the Database pane once
  stepping pauses (0.6 s with no new command), so each `:step` costs one
  veripb run and `:back` none.
- **Output:** as described under "Output and command line".
- **Transcript:** every line of the session, input included and nothing
  folded, as a virtual list (only the lines on screen are in the DOM, so a
  session of 800k lines opens at once); a filter box shows only the lines
  containing its text, in place of the browser's find; Copy and Download
  (`transcript.txt`) take everything.
- **Preserved:** the current and declared preserved sets, the proof line of
  the last change, and what was added or removed. Refreshed while the tab is
  open, whenever the formula or proof has changed (this runs veripb when the
  proof changes the set).
- **Extras:** refreshed in the same way. Status and Objective run veripb
  (`:check`'s probes, the objective bounds), so the tab shows at once with
  the Summary, and each fills in as it arrives (Objective first), showing
  veripb's progress meanwhile. The REPL caches both per session state, and a
  bare `:check` or `:objective` typed at the prompt fills the same cache, so
  reopening the tab, or opening it after those commands, runs nothing.
  - **Status:** `:check`'s verdict (`s VERIFIED …` or `NOT YET
    CONCLUDED`), the proof's checked and unchecked counts, a rejected
    line's reason, the intended conclusion (the sourced proof file's, or
    `:conclusion`'s; verified or not yet), and the veripb version.
  - **Certification (CakePB-CP):** the loaded formula's stem's
    certification in one line (certified with its verdict, stale, not
    certified, or certifying), and "Open in Certify", which shows the
    Certify tab on that stem. For `<stem>.opb` or CakePB-CP's
    `<stem>.cake.opb`.
  - **Objective:** `:objective`'s report: the objective, the best value
    found so far, and the best value with checked-deletion guarantees.
  - **Summary:** formula constraints and variables; database size, core
    and derived; labels; breakpoints; the prompt mode.
- **Glossary:** concepts for students new to pseudo-Boolean proofs
  (constraints, literals, unit propagation, slack, cutting planes, witness,
  proof goals, levels, …) and every proof rule from veripb-repl's `:help`
  topics, from veripb-repl's `teach::glossary`. Search matches terms and text;
  entries link to each other ("See also"). Underlined terms in a plain-English
  explanation open their entry, and the modal's "? <rule>" button opens the
  line's rule.
- **Editing:** through the command line (`:edit`,
  `:insert`, `:delete`, `:undo`).
- **Tab completion:** the TUI's completer (`tui::complete`) and its rules.
  - **The strip:** the suggestion strip above the command line updates as
    you type.
  - **Keys:** ↑/↓ move the highlight. Past the completer's limit, the
    last row counts the candidates left out. Tab inserts the highlighted
    candidate, or the only one, or the candidates' longest common prefix;
    it never submits. Esc hides the strip.
  - **What it completes:** commands and rule names, files for
    `:load`/`:source`/`:save`/`:instance`, `:help` topics, `:theme` names,
    and constraint IDs, labels and variables inside rule lines.
  - **Modes:** in `:debug` and `opb>` mode it offers that mode's own
    commands.
- **`:theme [<name>]`:** the TUI's palettes, read from veripb-repl
  (`tui::theme`), for the whole page while enhanced mode is open;
  remembered. Without a choice the page uses the REPL's `light` or `dark`
  palette following the browser's colour scheme.

Differences from `veripb-repl --plain`:
- A command error is printed and the session continues; `--plain` exits.
- The prompt is always `edit> ` in edit mode, without the de-asserted
  constraint.
- No "Working…" line before `:source` and `:instance`.

Certify tab (`modes/certify.js`), for one stem at a time:
- **Stem:** chosen from the stems with a `.scp`, `.opb`, `.pbp`,
  `.cake.opb` or `.core.pbp` in the files panel; it follows the formula
  loaded in Verify and the last solve, and Certify ▸ (Solve and Verify) and
  "Open in Certify" (Verify's Extras) set it.
- **Pipeline:** the stem's files, present or missing, and each step's
  state, on four lines: each encoding, and under it the proof checked
  against it.

  ```
  Solve      <stem>.scp → cps → <stem>.opb, <stem>.pbp
   ↳ Verify  <stem>.opb, <stem>.pbp → VeriPB → verdict
  Certify    <stem>.scp → encode → <stem>.cake.opb
   ↳ Verify  <stem>.cake.opb, <stem>.pbp → elaborate → <stem>.core.pbp → check → verdict
  ```

  The first Verify line is Verify's; the second is Certify's steps 2 and
  3, VeriPB's check against CakePB-CP's encoding and CakePB-CP's check of
  the kernel proof it writes.
- **Solve:** solves `<stem>.scp` in the Solve tab, as its Solve button does:
  the model being edited there if it is `<stem>.scp`, else opened from the
  files panel first; `<stem>.opb` and `<stem>.pbp` are added to the files
  panel, and the Solve tab shows the output. The toolbar says how it went;
  Stop stops it. With Verify and Certify, a model added to the files panel
  goes end to end without leaving the tab.
- **Verify:** VeriPB checks `<stem>.pbp` against cps's encoding
  `<stem>.opb` in this browser (`veripb <stem>.opb <stem>.pbp`,
  `pkg/veripb.wasm`, in `certify-worker.js`), as the Verify tab's
  `:check` does but on the files rather than the REPL session, and without
  the CakePB-CP service. It is disabled while either file is missing. Its
  result shows above the certificate (verdict, time, VeriPB's output on a
  failure), kept per stem and stale once either file changes. Stop stops it
  as it stops Certify.
- **Certify:** shown only when the page's server has the CakePB-CP service
  (`api/cake/version` answers; otherwise the tab says so, and comparing
  still works on files in the files panel). It checks `<stem>.pbp` with
  CakePB-CP, against the model the Solve tab solved to write it (else
  `<stem>.scp` from the files panel); it is disabled, saying which, while
  either is missing. Its three steps:
  1. the service encodes the model with `cake_pb_cp <stem>.scp`, CakePB-CP's
     own OPB;
  2. this browser checks `<stem>.pbp` against that OPB and elaborates it
     into a kernel proof (`veripb --force-checked-deletion <stem>.cake.opb
     <stem>.pbp --elaborate <stem>.core.pbp`, `pkg/veripb.wasm`), stopping
     if the kernel proof grows past the service's proof limit;
  3. the service checks the kernel proof with `cake_pb_cp <stem>.scp
     <stem>.core.pbp`.

  `<stem>.cake.opb` (also when a later step fails) and `<stem>.core.pbp` are
  added to the files panel. The certificate shows CakePB-CP's verdict
  (`s VERIFIED …`; for an optimisation problem, bounds on the objective as
  written), the model and kernel proof it checked with their SHA-256, the
  time, and which `cake_pb_cp` checked it; on a failure, the step and its
  messages. Certificates are kept per stem for the page's session; one
  whose model or proof has changed since is greyed as stale. Certify checks
  the files, not proof edits made in the REPL.
- **Encodings:** `<stem>.opb` (cps) and `<stem>.cake.opb` (CakePB-CP)
  compared constraint by constraint (`compare/opb.js`, in
  `compare-worker.js`; it stands in for OPBDiff). Constraints are paired by
  label (unlabelled ones by normal form) and compared in normal form: only
  `>=` (a `<=` negated, an `=` as both directions), negative coefficients
  written as negated literals, one term per variable, no zero terms,
  coefficients saturated and divided by their common divisor, terms
  sorted. Each is the same, differs, or only in one; the objective is
  compared the same way, and `preserved:` as a set. The list shows the
  differences (or all rows), filtered by label; clicking a row shows both
  as written and in normal form.
- **Proofs:** `<stem>.pbp` and the kernel proof `<stem>.core.pbp`, each
  with its lines, size, rules used (counted) and conclusion, compared step
  by step (`compare/pbp.js`, in `compare-worker.js`). A step is a
  statement with any subproof it opens; the header, `f N ;`, comments
  (`*`, `%`) and `qed` lines are not steps, and `del`, `delc`, `deld`
  and `delr` are one rule. Steps are paired in order by rule, skipping
  steps on one side where that brings the rules back in line. A pair is:
  - **same:** the same constraint in normal form (`rup`, `red`, `a`,
    `ia`, `pbc`, `e`), the same solution (`sol`, `soli`, `solx`: cps's
    literals all in the kernel proof's full assignment), the same
    `output`, `conclusion` or `end` without hints, or the same
    constraints named (`pol`, `del`: below);
  - **rewritten:** the same constraint by another rule (`red` as `rup`);
  - **same rule:** a `pol` or `del` when `<stem>.cake.opb` is not in the
    files panel, or another rule with nothing to compare;
  - **differs**, or **only cps** / **only kernel** for a step on one side.

  cps's proof names constraints by label, the kernel proof by ID. The
  encoding's constraints (`<stem>.cake.opb`) have IDs 1 to N in order (an
  `=` takes two); each constraint the kernel proof derives takes the next:
  `rup`, `pol`, `a`, `ia`, `pbc`, `dom`, `solx` and `soli` one, and a
  `red` or `dom` with a subproof one for its negation as the subproof
  opens, one for each `proofgoal`'s, and its own as it closes. A cps label
  is the ID of the kernel step paired with the latest cps step carrying it,
  or else of the encoding's constraint with that label; a `pol`'s terms
  must then be the kernel's, and a `del`'s IDs the kernel's. The detail
  shows cps's step with IDs for its labels (`@x?`: a label with no ID).

  The summary says where the kernel proof stops when VeriPB stopped
  elaborating. The list shows the differences (or all rows), filtered by
  rule or text; clicking a row shows both steps with their line numbers and
  subproofs, and what was compared. Steps are highlighted (literals; the
  `@label` before the rule, naming the constraint the step derives, in the
  label colour; constraints referred to, by label in cps's proof or by ID
  in the kernel proof, in the ID colour, so the two match; and the rule
  coloured by family: `rup`-like,
  `red`, `pol`, solutions, `del`, `output`/`conclusion`/`end`, from the
  theme's colours). Two options, remembered in the browser:
  - **subproof lines:** each step's subproof lines on rows of their own
    under it, indented by depth, blank on the side without them: VeriPB's
    elaboration writes out the subproofs of `red` steps that cps leaves
    for the checker to find, so cps's proof has no lines there;
  - **tint by rule:** each row (and its subproof lines) tinted faintly by
    its rule's colour (on by default).

How it works:
- **Shell:** `index.html`, `style.css` and `shell.js` provide the tab bar,
  status line, resource usage and files panel. All three tabs are mounted
  at start, each in its own element, and hidden rather than unmounted. The
  files panel's files live in the Verify tab's worker; the Solve and
  Certify tabs read and add them through the shell. The shell owns the
  certification (`modes/certification.js`): the Certify tab runs it, the
  Verify tab shows its status. Interfaces: `web/shell.js` (Verify),
  `web/modes/solver.js` and `web/modes/certify.js`.
- **Verify tab (enhanced mode):** `modes/repl-client.js` starts
  `repl-worker.js`, a module Web Worker. The worker compiles `pkg/repl.wasm`
  and `pkg/veripb.wasm`, then runs the REPL through `host.js`.
  - `modes/output-view.js` is the output pane and command line.
  - Enhanced mode asks the worker to watch the session. After every command
    the worker then also posts `vr_state()`'s summary (counts, mode,
    breakpoints, the rejected line, a `generation` that changes with the
    session). Each top pane is a virtual list (`modes/vlist.js`) that asks for
    the rows it shows with `vr_view(pane, start, count, filter)`, in chunks of
    200, kept until the session or filter changes; filtering runs in the REPL
    (`src/views.rs`). Tooltips and jumps look a constraint up with
    `vr_find`; Links asks `vr_line_ids` for the lines on screen; the Vim
    editor reads lines from the Proof pane's rows, plus its own edits until
    a fetch includes them.
- **Solve tab:** `modes/solver.js` starts `solver-worker.js`, a module Web
  Worker, on the first solve. For each solve it runs `pkg/cps.wasm` with
  `host.js`'s `runCommand` on a fresh in-memory filesystem holding only the
  model, posts cps's stdout and stderr lines in batches as they come, then
  posts the `.opb` and `.pbp` it wrote. Stop terminates the worker; the next
  solve starts another. The editor's checks run in `check-worker.js`, a
  worker of their own so a solve does not hold them up: `cps --check
  --json` (`pkg/cps.wasm`) on the model, its JSON posted back; an answer for
  text since changed is dropped. It also asks once for `cps --constraints
  --json`, for completion and signatures.
- **Certify tab:** certification (`modes/certification.js`) runs in
  `certify-worker.js`: it posts the
  model to `api/cake/encode`, runs `pkg/veripb.wasm` with `runCommand` (the
  kernel proof watched against the service's proof limit), then posts the
  model and kernel proof to `api/cake/check`.
- **Running veripb:** for each veripb invocation, `host.js` creates a fresh
  veripb instance on the same filesystem, with regular files as
  stdout/stderr. It copies those to `/.tmp/.veripb-stdout` and
  `/.tmp/.veripb-stderr`, and returns the exit code to the REPL. Temp files
  live in `/.tmp`, a dot-directory, so file completion does not offer it.
- **Vendored code:**
  - `@bjorn3/browser_wasi_shim` 0.4.2 in `web/vendor/browser_wasi_shim/`

  Unmodified, with its licence.

Tests (Node.js, after `scripts/build-web.sh`):

```
web/test/compare.sh              # every web/test/scripts/*.txt: native veripb-repl --plain vs web/pkg
node web/test/transcript.mjs <files-dir> [<dump-dir>] < script.txt
node web/test/state-check.mjs    # web-repl's JSON views vs the REPL's own :list, :show and :preserved output
node --max-old-space-size=6000 web/test/large-check.mjs   # opt-in, ~7 GB RAM: a 1.1M-line proof through the views
node web/test/host-check.mjs     # host.js's fixes to the WASI shim's in-memory files (linear-time writes)
node web/test/solver-check.mjs   # pkg/cps.wasm on pkg/models: its proofs verify with pkg/veripb.wasm; output as native cps with CPS=<cps>; cps --check's problems; cps --constraints; runCommand's watch limit
node web/test/refs-check.mjs     # which words of a proof line are constraint refs (modes/refs.js)
node web/test/teach-check.mjs    # plain-English explanations: sample lines, and a sweep of veripb's correct instances
node web/test/compare-check.mjs  # compare/opb.js and compare/pbp.js; with CPS and CAKE_PB_CP, the examples encoded both ways, and with VERIPB their proofs elaborated and compared step by step (GCS_SCP_CASES: every case)
CHROME=<chrome> [PLAYWRIGHT_CORE=<dir>] node web/test/browser-smoke.mjs [url]   # the page in a browser
```

`state-check.mjs` runs the plain demo scripts and checks, at every `pbp>`
prompt:
- `vr_state()`'s proof statuses and breakpoints against `:list`
- its database against `:show`

It also checks `vr_preserved()` against `:preserved` on veripb's
`add_preserved_var*` test instances.

`teach-check.mjs` checks the plain-English explanations of sample `rup`,
`pol`, `red` and `a` lines, then explains every checked line of those rules
in veripb's `tests/instances/correct/version3` and fails if one has no
explanation, a `rup` replay does not reach its conflict, or a glossary link
has no entry. It also checks that every link and see-also in the glossary
exists.

`browser-smoke.mjs` needs the `playwright-core` npm package and a Chrome or
`chrome-headless-shell` executable, and a running `scripts/serve.py`
(default URL `http://127.0.0.1:8000/`), or `cake-service --web web` to
test Certify too. It drives the Verify tab: dropped files,
a verify run, example files and double-click `:load`, the
pane titles and statuses, the database filter, breakpoints, a splitter drag
remembered across a reload, Tab completion, `:theme`, the transcript, and the Extras
tab (objective bounds, `:check` verdict), the Preserved tab, the pane filters,
and the size limits on added files; then the Solve tab: an example solved,
the result filter, Verify into the REPL and `:check`, the model kept across
tabs, Verify going stale after an edit, and a broken model's error. With the
CakePB-CP service, through the Certify tab (opened by Certify ▸ in Solve and
Verify and by Extras' link), it certifies an optimum and an unsatisfiable model, checks
that the constraints match and the proof steps line up, the certificate going
stale in Certify and in Extras when the proof is rewritten, and Certify
disabled for a stem without a model. With or without it, the pipeline's
four lines, and Verify checking the proof against cps's encoding (stale
too when the proof is rewritten, with the service). Without the service, there is no
Certify button, an added CakePB-CP encoding is still compared, and the
Proofs view says it needs the kernel proof. Last, a model added to the
files panel is solved, verified and (with the service) certified from the
Certify tab.

## CakePB-CP service

`cake-service/` lets the page certify a solve with CakePB-CP
(`cake_pb_cp`), the formally verified checker from
[CakePB](https://gitlab.com/MIAOresearch/software/cakepb), which has no
WebAssembly build. It runs only `cake_pb_cp`. cps and VeriPB, which are
not verified, run in the browser (the Certify tab, above). The
verdict rests on `cake_pb_cp` alone: it reads the model and the kernel
proof itself, encodes the model itself, and checks the proof against that
encoding.

Endpoints (`cake-service/src/lib.rs`):

| Request | Response |
|---|---|
| `GET /api/cake/version` | `{version, limits}`: `cake_pb_cp`'s version lines (build date, CakeML and HOL4 commits), and the size and time limits |
| `POST /api/cake/encode`, body: the model | 200: `cake_pb_cp model.scp`'s OPB, as text. 422 `{error}`: `cake_pb_cp` could not encode it (its message, e.g. `unsupported constraint: frob`) |
| `POST /api/cake/check`, multipart: `model`, `proof` (a kernel proof) | 200 `{verified, verdict, output, model_sha256, proof_sha256, seconds}` from `cake_pb_cp model.scp proof.pbp`; `verified` when it printed `s VERIFIED …` (`verdict`) |

Errors are `{error}` with status 400 (malformed, or a file that fails the
input checks), 413 (over a size limit), 422, 429 (nginx's rate limit), 503
(busy; `Retry-After`), 504 (past the time limit) or 500. `cake_pb_cp` exits
0 on most failures, so the service judges by its output: an encoding is
stdout with nothing on stderr, a check passes on an `s VERIFIED` line.

Input checks (`cake-service/src/input.rs`), before `cake_pb_cp` runs: each
file is UTF-8 text with no control characters but tab, line feed and
carriage return; a model is one s-expression (brackets balanced, nested at
most 32 deep, nothing after it); a kernel proof starts with
`pseudo-Boolean proof version `. Posted files are written under fixed names
(`model.scp`, `proof.pbp`); nothing posted becomes an argument or a path.

Isolation and limits:
- **Each run:** a new temporary directory holding only the posted files;
  `cake_pb_cp` (statically linked) runs in bubblewrap with every namespace
  unshared (no network, a new PID namespace) and no further user
  namespaces allowed (`--disable-userns`; where `/proc/sys` is read-only,
  as in a container, bubblewrap cannot apply that, and the service logs
  that it runs without it), all capabilities dropped, a
  clean environment, and nothing mounted but itself and that directory,
  read-only. Resource limits: CPU time (`--time-limit`; wall clock twice
  that), address space (Linux; CakeML heap + stack + 256 MiB; `--heap` and
  `--stack`, passed as `CML_HEAP_SIZE` and `CML_STACK_SIZE`), no core
  dumps, 1 MiB files, 64 descriptors. Output past its limit (`--opb-limit`
  64 MiB for an encoding, 1 MiB for a check) ends the run. A run killed by
  the memory limit is reported as stopped (422).
- **Requests:** `--jobs` runs at a time and `--queue` waiting; past that,
  503. Bodies over `--model-limit` or `--proof-limit` are refused. The log
  has one line per request: endpoint, size, outcome, never the contents.
- **Service** (`cake-service/cake-service.service`): the unprivileged
  system user `cake-service` (created by `deploy-cake.sh`), no home
  directories, a private `/tmp`, kernel settings, modules, logs and clock
  protected; network to and from localhost only, listening
  on 127.0.0.1:8090; `MemoryMax=448M` (no swap; a run past it is killed,
  the service carries on), `CPUQuota=100%`, `TasksMax=64`.
- **nginx** (`cake-service/nginx/`): only the three endpoints are proxied
  (version GET, encode and check POST; other `/api/cake/` paths are 404),
  with body limits set from the service's model and proof limits. Rate
  limits answer 429 with a JSON `{error}` and `Retry-After`:

  | Zone | Applies to | Limit |
  |---|---|---|
  | `cake_run` | encode and check, per address | 6 a minute (3 certifications), burst 4 |
  | `cake_all` | encode and check, all addresses together | 30 a minute, burst 10 |
  | `cake_info` | version (asked on every page load), per address | 30 a minute, burst 20 |
  | `cake_conn` | encode and check, per address | 1 at a time |
- **Start-up:** the service runs `cake_pb_cp` once in the sandbox and exits
  if that fails, so it never runs unsandboxed by accident.
  `--no-sandbox` (development only) runs it directly.

Defaults (`cake-service/options.default`, installed as
`/etc/cake-service/options`) suit a 1 GiB host: `--jobs 1 --queue 4 --heap
256 --stack 64 --time-limit 60 --proof-limit 16` (a 1 MiB model limit). A
2 MB kernel proof (nqueens_8) peaks at about 200 MiB and checks in 0.05 s;
`cake_pb_cp` works with a smaller heap too, only slower.

Deploy on the web server (Debian 13, or another Linux with nginx and
systemd; x86_64 or aarch64), as the user that owns the checkout:

```
sudo apt install bubblewrap build-essential git curl nginx    # and Rust: https://rustup.rs
scripts/deploy.sh               # the page, then the service (--web-only: the page only)
```

`deploy.sh` first checks what the service needs (`deploy-cake.sh
--preflight`: bubblewrap 0.8 or later, static glibc, cargo, unprivileged
user namespaces), then builds and copies the page, then runs
`deploy-cake.sh`: it builds `cake_pb_cp` and `cake-service` (one cargo job
on a host under 2 GiB), installs them to `/opt/cake-service/bin`, installs
`/etc/cake-service/options` if absent, runs the sandbox self-test, starts
the systemd unit, checks the service with `scripts/check-cake.sh`, and
installs the nginx zones and snippet. Once, add
`include snippets/cake-service.conf;` to the nginx server block that
serves the page, then `sudo nginx -t && sudo systemctl reload nginx`. The
page shows Certify once `/api/cake/version` answers. Then, from anywhere:

```
scripts/check-cake.sh https://<site>/ --rate
```

It checks the version, an encoding and a verified check of
`cake-service/tests/data/`, the refusals (400, 413, 403/405, 404) and, with
`--rate`, that rapid requests get a 429 (this uses up the address's
allowance for a minute). `journalctl -u cake-service` shows the service's
log.

To give the service more room: edit `/etc/cake-service/options` (more
`--jobs`, a bigger `--heap`), raise the memory and CPU caps to match with
`sudo systemctl edit cake-service` (`[Service]`, `MemoryMax=`,
`CPUQuota=`), then `sudo systemctl restart cake-service`. After changing
`--model-limit` or `--proof-limit`, run `scripts/deploy-cake.sh` again so
nginx's body limits follow.

Where AppArmor restricts unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns`, Ubuntu 23.10 and later),
`deploy-cake.sh` installs `cake-service/apparmor/cake-service-bwrap`. That
profile lets only the service's own copy of bubblewrap
(`/opt/cake-service/bin/bwrap`) create them. To move to another
`cake_pb_cp`, move the cp-solver pin to a commit with newer assembly in
its `lib/` (`scripts/update-upstream.sh cp-solver`), set `cakeml_commit` in
`scripts/build-cake.sh` to the CakeML commit it was built with (its
`CakeML:` version line; the build checks this) and deploy again.

Locally (Linux or macOS), without nginx:

```
scripts/run-local.sh [--release] [--no-build] [port] [address]   # default: 8000 127.0.0.1
```

This initialises missing submodules, prepares unprepared `work/` trees,
runs `build-web.sh` (cp-solver's dev branch; `--release`: main) and
`build-cake.sh`, then serves the page and `/api/cake/` at
`http://127.0.0.1:8000/` until Ctrl-C. `--no-build` only serves.
`cake_pb_cp` runs in bubblewrap where that works (Linux), otherwise
unsandboxed. The server alone:

```
work/cake/bin/cake-service --cake work/cake/bin/cake_pb_cp --no-sandbox --web web --listen 127.0.0.1:8000
```

`--web <dir>` serves the page too, with `serve.py`'s headers.

Tests: `CAKE_PB_CP=<cake_pb_cp> cargo test` in `cake-service/`. They cover
each endpoint, the input checks, the size, output, CPU-time and wall-clock
limits, a killed run and the queue, against a stand-in script. With `$CAKE_PB_CP` set, they also run the
real `cake_pb_cp` on `tests/data/`: a model and the kernel proof made from
cp-solver's proof of it.

`compare.sh` builds native veripb and veripb-repl from the unpatched
submodules. It removes prompts, "Working…" lines and temp-file names from
both transcripts, then diffs them and the files each run leaves behind. The
scripts are the four veripb-repl demo walkthroughs in plain-mode form.

## Checks

Compare the WASI binary with a native build of unpatched `upstream/veripb`
on veripb's own test instances (`work/veripb/tests/instances`, 387 proofs at `f41ce91`).
Exit codes match on every instance. Two instances under `incorrect/`
(`version2` and `version3` `solution_not_propagating`) have several
violations, and the two builds report a different one first.

#!/bin/sh
# Koda — one-command user install of a STAGED build (M4 format A).
#
#   sh install.sh <stage-dir> [--prefix DIR] [--project-root DIR] [--applications-dir DIR]
#   sh install.sh --uninstall [--prefix DIR] [--applications-dir DIR]
#
# <stage-dir> is what packaging/build.cjs stages (dist/koda/<version>) or a
# copy of it (artifacts/koda-<version>-<commit>). POSIX sh; coreutils +
# tar + sha256sum (or shasum). Keep install.sh beside lib.cjs. No root, no network.
# NO NODE IS REQUIRED, USED OR LOOKED UP on the machine (K2-02, decision A): the
# stage carries the bundled runtime archive (koda-runtime-linux-x64.tar.gz) and the
# `node` extracted from it is what runs the closed-set verification and the host.
#
# Order of work (nothing is replaced until every step passes):
#   1. VERIFY STAGE: receipt.json is parsed in pure sh and EVERY file it lists —
#      including the runtime archive — is re-hashed against it; the receipt must
#      name this app's identity, a git HEAD and a clean tree.
#   2. VERIFY RUNTIME ARCHIVE MEMBERS: `tar -tzf` (names) + `tar -tvzf` (types) list every member; any
#      absolute path, any «..» component and any non-regular/non-directory member
#      (symlink, hardlink, device, fifo) is refused BEFORE extracting anything.
#   3. EXTRACT the runtime into a private (0700) temp dir on the same filesystem
#      as PREFIX (its parent), then use THAT node — never a system Node — to run
#      the lib.cjs closed-set verification (verifyStage + checkInstalledLayout).
#   4. INSTALL binary, launcher, transcription helper, icon (+ the .desktop template and
#      receipt.json) via temp-file + re-hash + rename, so a RUNNING
#      binary can be replaced and an interrupted install never leaves a half-written
#      file; the extracted runtime moves into place as PREFIX/runtime by atomic
#      rename (an old runtime is moved aside, then removed). On any failure nothing
#      is replaced and every temp dir is removed.
#   5. Write ~/.local/share/applications/com.abitog.Koda.desktop with
#      @INSTALL_DIR@ resolved and Exec=env KODA_PROJECT_ROOT=<project root> "<launcher>"
#      (the one variable the closed launcher accepts).
#
# Defaults (documented):
#   PREFIX        $XDG_DATA_HOME/koda, i.e. ~/.local/share/koda
#   APPLICATIONS  $XDG_DATA_HOME/applications, i.e. ~/.local/share/applications
#   PROJECT ROOT  required: --project-root DIR (the folder your agent sessions run in;
#                 the island derives its project id from this directory).
#
# Idempotent: reinstalling over itself is a no-op that succeeds. --uninstall removes
# exactly the installed files, the package directories a 0.2.x install still holds (rmdir, real and empty only, never
# rm -r), PREFIX/runtime (only when it is a REAL directory
# directly inside PREFIX — a symlink is left alone) and the .desktop, and the install
# dir only when it is then empty. It never touches the Preview or com.abitog.Abito roots.
set -eu
umask 022

ID="com.abitog.Koda"
DESKTOP="$ID.desktop"
RUNTIME_ARCHIVE="koda-runtime-linux-x64.tar.gz"
# Closed-set verifier beside this script; run by the EXTRACTED runtime's node.
LIB="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)/lib.cjs"
EXEC_FILES="koda koda-launcher koda-transcribe"

die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
note() { printf '%s\n' "$*"; }

usage() {
  cat <<'USAGE'
Koda one-command installer (user-local, no root, no network).

  sh install.sh <stage-dir> [--prefix DIR] [--project-root DIR] [--applications-dir DIR]
  sh install.sh --uninstall [--prefix DIR] [--applications-dir DIR]

  <stage-dir>           staged build: dist/koda/<version> or a copy of it
                        (artifacts/koda-<version>-<commit>)
  --prefix DIR          install dir (default: ~/.local/share/koda)
  --project-root DIR    (required) KODA_PROJECT_ROOT written into the launcher entry:
                        the folder your agent sessions run in
  --applications-dir D  where the .desktop goes (default: ~/.local/share/applications)
  --uninstall           remove the installed files, PREFIX/runtime and the .desktop entry
  -h, --help            this text

No Node is required on the machine: the stage ships the bundled runtime archive
(koda-runtime-linux-x64.tar.gz). Its sha256 is verified against receipt.json, its
tar members are audited (no absolute paths, no «..», no symlinks/hardlinks/devices),
it is extracted into a private 0700 temp dir, and the extracted `node` is what runs
the closed-set verification. Every shipped file is re-hashed BEFORE anything is
installed; no symlinks or extras. Any mismatch aborts without touching the system.
Reinstalling is safe (idempotent).
USAGE
}

# ---- arguments ---------------------------------------------------------------
[ -n "${HOME:-}" ] || die "HOME is not set"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
PREFIX="$DATA_HOME/koda"
APPS="$DATA_HOME/applications"
ROOT=""
STAGE=""
UNINSTALL=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --uninstall) UNINSTALL=1 ;;
    --prefix) [ "$#" -ge 2 ] || die "--prefix needs a directory"; PREFIX="$2"; shift ;;
    --project-root) [ "$#" -ge 2 ] || die "--project-root needs a directory"; ROOT="$2"; shift ;;
    --applications-dir) [ "$#" -ge 2 ] || die "--applications-dir needs a directory"; APPS="$2"; shift ;;
    -*) die "unknown option: $1 (see --help)" ;;
    *) [ -z "$STAGE" ] || die "only one stage directory is accepted"; STAGE="$1" ;;
  esac
  shift
done

# ---- path safety (these strings end up inside a .desktop Exec line) ---------------
# Absolute, normalized, only [A-Za-z0-9_./-]: no spaces, quotes, %, $, backticks,
# backslashes, '|' or '&', so nothing needs escaping in sed or in the Exec field.
safe_path() {
  case "$1" in /*) ;; *) return 1 ;; esac
  case "$1" in *[!A-Za-z0-9_./-]*) return 1 ;; esac
  case "$1" in *//*|*/./*|*/../*|*/.|*/..|*/) return 1 ;; esac
  [ "$1" != "/" ]
}
# The installed Electron apps' identities and runtime roots are never ours.
not_foreign() {
  case "$1" in
    *com.abitog.Abito|*com.abitog.Abito/*|*com.abitog.Abito.*|*abito-desktop*|*.var/app*) return 1 ;;
  esac
}
check_dir_arg() { # name value
  safe_path "$2" || die "$1 must be an absolute, normalized path made of [A-Za-z0-9_./-]: $2"
  not_foreign "$2" || die "$1 points at another installed app root, refusing: $2"
}
check_dir_arg "--prefix" "$PREFIX"
check_dir_arg "--applications-dir" "$APPS"
[ "$PREFIX" != "$HOME" ] || die "--prefix must not be your home directory"
[ "$PREFIX" != "$APPS" ] || die "--prefix and --applications-dir must differ"

sha_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else die "sha256sum (or shasum) is required to verify the stage"
  fi
}

refresh_desktop_db() {
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$APPS" >/dev/null 2>&1 || true; fi
}

# ---- temp paths and cleanup (same filesystem as PREFIX: atomic renames) -------------
TMP_SUFFIX=".new.$$"
TMPBASE="$(dirname "$PREFIX")"
RUNTIME_TMP="$TMPBASE/.runtime.new.$$"
RUNTIME_OLD="$TMPBASE/.runtime.old.$$"
# K3-09 M-INST5 (verifier F1 on M-INST4): this trap is armed before any check runs, so it must not reach anything under
# PREFIX or APPS until the layout chain has been proven safe. A refused symlinked PREFIX/applications dir (or a symlinked
# parent) would otherwise be FOLLOWED here, unlinking receipt.json.new.$$ / .new.$$.com.abitog.Koda.desktop inside the very
# folder the run just refused to touch — and «nothing was removed» / «nothing was installed» would not be strictly true.
#   0: the chain is not proven → the trap only sweeps the private temp dir IT created (nothing through PREFIX/APPS)
#   1: the chain passed → the temp files and the old runtime are ours to remove or put back
CLEAN_OK=0
RUNTIME_TMP_OWNED=0
# K3-09 M-INST7 (verifier FAIL on M-INST6): RUNTIME_OLD is named after THIS run's pid, but that name is not proof of
# ownership: a run killed with SIGHUP/SIGQUIT/SIGKILL (or a power cut) leaves `$RUNTIME_OLD` behind, and a later run that
# happens to get the same pid would have restored THAT directory over the working runtime. Only the `mv` this run performs
# arms the restore below.
RUNTIME_OLD_OWNED=0
cleanup() {
  trap - EXIT INT TERM HUP QUIT
  if [ "$RUNTIME_TMP_OWNED" -eq 1 ] && [ -d "$RUNTIME_TMP" ]; then rm -rf "$RUNTIME_TMP"; fi
  [ "$CLEAN_OK" -eq 1 ] || return 0
  # a crash after the old runtime was moved aside but before the new one moved in:
  # put the old one back, nothing is lost. Only a directory THIS run moved aside is ours: a stale
  # `.runtime.old.<pid>` from a killed run is never touched (see RUNTIME_OLD_OWNED).
  # K3-09 M-INST6 (verifier finding on M-INST5): the new runtime may already be renamed into
  # PREFIX/runtime (the interrupt landed on that very rename), so the restore REPLACES it: an
  # `mv` into an existing directory NESTS it (runtime/.runtime.old.$$) and leaves a broken
  # runtime and a stale leftover behind. The aborted run keeps the OLD runtime, byte for byte,
  # and removes what it had just put in its place.
  if [ "$RUNTIME_OLD_OWNED" -eq 1 ] && [ -d "$RUNTIME_OLD" ]; then
    if [ -d "$PREFIX/runtime" ] && [ ! -L "$PREFIX/runtime" ]; then rm -rf "$PREFIX/runtime"; fi
    mv "$RUNTIME_OLD" "$PREFIX/runtime" 2>/dev/null || true
  fi
  for f in ${INSTALL_FILES:-} receipt.json; do rm -f "$PREFIX/$f$TMP_SUFFIX" 2>/dev/null || true; done
  rm -f "$APPS/.new.$$.$DESKTOP" 2>/dev/null || true
}
# K3-09 M-INST6 (verifier finding on M-INST5, install.sh:421-426): `trap cleanup EXIT INT TERM` was ONE handler for
# four signals. Under dash (the /bin/sh of this host), bash and busybox ash a trap set for INT/TERM runs its handler
# and the script then CONTINUES after the interrupted command — so a Ctrl-C/SIGTERM in the middle of the install went
# on installing (and exited 0) instead of stopping. EXIT keeps cleanup as the last thing a normal failure runs; INT and
# TERM clean up AND leave with the shell's conventional status (130, 143). cleanup drops every trap on its first line,
# so the `exit` inside those handlers cannot run it a second time.
# K3-09 M-INST7 (verifier FAIL on M-INST6): HUP and QUIT were not trapped at all, so closing the terminal killed the
# installer without cleanup — exactly how a `.runtime.old.<pid>` left beside PREFIX appears. They clean up and exit
# 129/131 like the others.
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 129' HUP
trap 'cleanup; exit 131' QUIT

# K3-09 M6c-1: a copy of lib.cjs RETIRED_LEGACY_DIRS (the seven package directories of a 0.2.x install, DEEPEST FIRST).
# --uninstall must not depend on the installed runtime to take them away: after a first run kept a directory the runtime is
# already gone, and the retry would otherwise leave an empty prefix behind. upgrade-check.cjs pins this literal against
# RETIRED_LEGACY_DIRS, so the two cannot drift. Same rules as below: rmdir only, real and empty only, never rm -r.
LEGACY_DIRS_FALLBACK="desktop-daemon/src/minikodas desktop-daemon/src desktop-daemon desktop-harness/bin desktop-harness/src desktop-harness desktop-pi"

# K3-09 M6c-1: the package directories an earlier release staged (lib.cjs RETIRED_LEGACY_DIRS, deepest first). An UPDATE
# only tolerates them — an empty directory left by 0.2.x is harmless — so this runs on --uninstall only, and it removes a
# directory ONLY when it is a real, empty directory inside PREFIX: `rmdir` never recurses, and a symlink (or a path
# component that is one) is never followed, so a file somebody else put there keeps the directory and prints a note. A
# failure never ends the run: the leftover is harmless (the layout check tolerates exactly these paths).
remove_retired_dirs() {
  for dir in ${RETIRED_DIRS:-}; do
    victim="$PREFIX/$dir"
    if path_crosses_link "$dir" || [ -L "$victim" ]; then
      note "Kept $victim: it is a symlink, not ours to remove."
    elif [ -d "$victim" ]; then
      # a removed empty directory says nothing (the baseline's rmdir was silent); only a KEPT one is noted
      rmdir "$victim" 2>/dev/null || note "Kept $victim: it still holds files that are not ours."
    fi
  done
  return 0
}

# ---- uninstall ------------------------------------------------------------------------
if [ "$UNINSTALL" -eq 1 ]; then
  [ -z "$STAGE" ] || die "--uninstall takes no stage directory"
  # K3-09 M-INST4: the install refuses a PREFIX or applications dir that is a symlink or has a symlinked parent
  # (checkInstalledLayout + the install-time walk); the uninstall refuses the very same chain, BEFORE it reads or removes
  # anything, so it never deletes inside a folder the symlink points to.
  for chain in "$PREFIX" "$APPS"; do
    walk="$chain"
    while :; do
      if [ -L "$walk" ]; then die "unsafe installed layout: $walk is a symlink (in the path of $chain): nothing was removed"; fi
      parent="$(dirname "$walk")"
      [ "$parent" != "$walk" ] || break
      walk="$parent"
    done
  done
  # The file list comes from the bundled runtime's node, or from the installed
  # receipt; without either, only what is surely ours is removed.
  UN_FILES=""
  if [ -d "$PREFIX/runtime" ] && [ ! -L "$PREFIX/runtime" ] && [ -f "$PREFIX/runtime/node" ] && [ ! -L "$PREFIX/runtime/node" ]; then
    UN_FILES="$("$PREFIX/runtime/node" -e 'process.stdout.write(require(process.argv[1]).STAGED.join(" "))' "$LIB" 2>/dev/null)" || UN_FILES=""
  elif [ -f "$PREFIX/receipt.json" ] && [ ! -L "$PREFIX/receipt.json" ]; then
    UN_FILES="$(awk '/^  "files": \{$/{f=1;next} f&&/^  \}/{f=0} f' "$PREFIX/receipt.json" | sed -n 's/^    "\([^"]*\)": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p')" || UN_FILES=""
  fi
  removed=""
  # K3-09 M-INST2: a directory INSIDE the prefix that is a symlink (desktop-pi -> /elsewhere) would make `rm -f
  # "$PREFIX/desktop-pi/x"` delete the OUTSIDE file: testing only the last component is not enough. Every directory
  # component between PREFIX and each file named below is lstat-checked (and `..` refused) BEFORE anything is removed;
  # one link anywhere aborts the whole uninstall with nothing touched. Both loops (retired and STAGED) read this same list.
  path_crosses_link() {
    rel="$1"; walk="$PREFIX"
    case "/$rel/" in */../*|*//*) return 0 ;; esac
    while :; do
      case "$rel" in */*) ;; *) return 1 ;; esac
      walk="$walk/${rel%%/*}"; rel="${rel#*/}"
      if [ -L "$walk" ]; then return 0; fi
    done
  }
  # K3-09 M-INST: the files an earlier release staged and this one retired (same closed list as the update path: the two
  # named retirements plus the 0.2.x package trees, M6c-1. The uninstaller reads it from the installed runtime's node, the
  # only place it exists, and skips it when that is gone), and the package directories that same runtime knows about.
  UN_RETIRED=""
  UN_RETIRED_DIRS=""
  if [ -d "$PREFIX/runtime" ] && [ ! -L "$PREFIX/runtime" ] && [ -f "$PREFIX/runtime/node" ] && [ ! -L "$PREFIX/runtime/node" ]; then
    UN_RETIRED="$("$PREFIX/runtime/node" -e 'process.stdout.write(require(process.argv[1]).RETIRED_ALL_FILES.join(" "))' "$LIB" 2>/dev/null)" || UN_RETIRED=""
    UN_RETIRED_DIRS="$("$PREFIX/runtime/node" -e 'process.stdout.write(require(process.argv[1]).RETIRED_LEGACY_DIRS.join(" "))' "$LIB" 2>/dev/null)" || UN_RETIRED_DIRS=""
  fi
  for f in $UN_RETIRED $UN_FILES receipt.json; do
    if path_crosses_link "$f"; then die "unsafe installed layout: $PREFIX/$f passes through a symlink (or «..»): nothing was removed"; fi
  done
  for f in $UN_RETIRED; do
    if [ -f "$PREFIX/$f" ] && [ ! -L "$PREFIX/$f" ]; then rm -f "$PREFIX/$f"; removed="$removed $f"; fi
  done
  for f in $UN_FILES receipt.json; do
    if [ -e "$PREFIX/$f" ] || [ -L "$PREFIX/$f" ]; then rm -f "$PREFIX/$f"; removed="$removed $f"; fi
  done
  if [ -e "$APPS/$DESKTOP" ] || [ -L "$APPS/$DESKTOP" ]; then rm -f "$APPS/$DESKTOP"; removed="$removed $DESKTOP(applications)"; fi
  # PREFIX/runtime is removed only when it is a REAL directory directly inside PREFIX.
  if [ -d "$PREFIX/runtime" ] && [ ! -L "$PREFIX/runtime" ]; then
    rm -rf "$PREFIX/runtime"
    removed="$removed runtime/"
  elif [ -L "$PREFIX/runtime" ]; then
    note "Kept $PREFIX/runtime: it is a symlink, not ours to remove."
  fi
  # K3-09 M6c-1: the package directories of a 0.2.x install (deepest first, real and empty only) and then PREFIX itself when
  # nothing else is left. This is the ONE place they are removed: an update keeps them (tolerated, empty). The list comes
  # from the installed runtime when it can still answer, else from the literal copy in this script: the retry after a kept
  # directory has no runtime left to ask.
  RETIRED_DIRS="${UN_RETIRED_DIRS:-$LEGACY_DIRS_FALLBACK}"
  remove_retired_dirs
  rmdir "$PREFIX" 2>/dev/null || true
  refresh_desktop_db
  if [ -n "$removed" ]; then note "Removed:$removed"; else note "Nothing to remove (not installed under $PREFIX)."; fi
  if [ -d "$PREFIX" ]; then note "Kept $PREFIX: it still holds files that are not ours."; fi
  note "No other installed app was touched."
  exit 0
fi

# ---- 1. VERIFY FIRST --------------------------------------------------------------------
for tool in tar awk sed grep cut wc; do
  command -v "$tool" >/dev/null 2>&1 || die "required tool missing: $tool (also needed: sha256sum or shasum)"
done
[ -n "$STAGE" ] || { usage >&2; exit 2; }
[ -n "$ROOT" ] || die "--project-root DIR is required (the folder your agent sessions run in)"
safe_path "$ROOT" || die "--project-root must be an absolute, normalized path made of [A-Za-z0-9_./-]: $ROOT"
[ -d "$ROOT" ] || die "--project-root is not a directory: $ROOT (pass --project-root DIR)"
[ -d "$STAGE" ] && [ ! -L "$STAGE" ] || die "stage is not a directory: $STAGE"
STAGE="$(cd "$STAGE" && pwd -P)"
RECEIPT="$STAGE/receipt.json"
[ -f "$RECEIPT" ] && [ ! -L "$RECEIPT" ] || die "no receipt.json in $STAGE"

grep -q "^  \"identifier\": \"$ID\",\$" "$RECEIPT" || die "receipt identifier is not $ID"
grep -q '^    "head": "[0-9a-f]\{40\}",$' "$RECEIPT" || die "receipt carries no git HEAD"
grep -q '^    "clean": true,$' "$RECEIPT" || die "receipt does not attest a clean tree"

# the "files" block: one `"name": "sha256"` line per file, nothing else
block="$(awk '/^  "files": \{$/{f=1;next} f&&/^  \}/{f=0} f' "$RECEIPT")"
[ -n "$block" ] || die "receipt has no files block"
parsed="$(printf '%s\n' "$block" | sed -n 's/^    "\([^"]*\)": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1 \2/p')"
[ "$(printf '%s\n' "$block" | wc -l)" -eq "$(printf '%s\n' "$parsed" | wc -l)" ] || die "receipt files block is malformed"
names="$(printf '%s\n' "$parsed" | cut -d' ' -f1)"
[ -n "$names" ] || die "receipt lists no files"

# every file the receipt names — the runtime archive included — is hashed here
for f in $names; do
  want="$(printf '%s\n' "$parsed" | sed -n "s|^$(printf '%s' "$f" | sed 's/[.]/\\./g') \\([0-9a-f]\\{64\\}\\)\$|\\1|p")"
  [ -n "$want" ] || die "receipt has no hash for $f"
  [ -f "$STAGE/$f" ] && [ ! -L "$STAGE/$f" ] || die "$f is missing from the stage (or is not a regular file)"
  got="$(sha_of "$STAGE/$f")"
  [ "$got" = "$want" ] || die "HASH MISMATCH for $f (receipt $want, file $got): nothing was installed"
done
ARCHIVE_WANT="$(printf '%s\n' "$parsed" | sed -n "s|^$RUNTIME_ARCHIVE \([0-9a-f]\{64\}\)\$|\1|p")"
[ -n "$ARCHIVE_WANT" ] || die "receipt has no hash for $RUNTIME_ARCHIVE (this installer requires the bundled runtime archive)"

note "Stage verified against receipt.json ($STAGE)."

# ---- 2. runtime archive members: refuse anything but regular files and dirs --------------
# Tar-agnostic (GNU tar on Linux, bsdtar on macOS): member NAMES come from `tar -tzf` (one per line, the same on both),
# member TYPES from the first character of each `tar -tvzf` line (the mode string, the same on both). Never parse the
# -tv columns: their number differs between tars (GNU 5 before the name, bsdtar 8).
names_list="$(tar -tzf "$STAGE/$RUNTIME_ARCHIVE" 2>/dev/null)" || die "cannot list the runtime archive $RUNTIME_ARCHIVE (corrupt, or tar is missing)"
types_list="$(tar -tvzf "$STAGE/$RUNTIME_ARCHIVE" 2>/dev/null | cut -c1)" || die "cannot list the runtime archive $RUNTIME_ARCHIVE (corrupt, or tar is missing)"
[ -n "$names_list" ] || die "the runtime archive $RUNTIME_ARCHIVE is empty"
# Pair each name with its type in ONE linear pass, then audit the pairs in a single loop (linear in the member count,
# ~16 000 for the real runtime). Everything reaches awk on STDIN, never on its command line: Linux caps one argument at
# 128 KiB, which an archive of ~131 000 members would exceed. Input: the type count, the types, then the names.
count="$(printf '%s\n' "$types_list" | wc -l | tr -d ' ')"
pairs="$({ printf '%s\n' "$count"; printf '%s\n' "$types_list"; printf '%s\n' "$names_list"; } | awk '
  NR == 1 { n = $0 + 0; next }
  NR <= n + 1 { t[NR - 1] = $0; next }
  $0 == "" { exit 3 }
  { i = NR - n - 1; printf "%s %s\n", t[i], $0 }
  END { if (NR - n - 1 != n) exit 3 }')" \
  || die "the runtime archive $RUNTIME_ARCHIVE has member names that tar cannot list one per line"
while IFS= read -r pair; do
  first=${pair%"${pair#?}"}
  member=${pair#??}
  case "$first" in
    -|d) ;; # regular file or directory
    *) die "refusing runtime archive member «$member»: not a regular file or directory (symlink/hardlink/device/fifo)" ;;
  esac
  case "$member" in
    /*) die "refusing runtime archive member «$member»: absolute member paths are not allowed" ;;
  esac
  comp=${member#./}
  case "$comp" in
    ..|../*|*/..|*/../*) die "refusing runtime archive member «$member»: «..» components are not allowed" ;;
  esac
  case "$member" in
    .|./|./*) ;; # members are relative to the runtime root (as build-runtime.cjs packs them)
    *) die "refusing runtime archive member «$member»: not relative to the runtime root" ;;
  esac
done <<MEMBERS
$pairs
MEMBERS

# ---- 3. extract into a private temp dir, then verify with THAT node ----------------------
mkdir -p "$TMPBASE" || die "cannot create $TMPBASE"
mkdir -m 700 "$RUNTIME_TMP" || die "cannot create the private runtime temp dir: $RUNTIME_TMP"
RUNTIME_TMP_OWNED=1 # the temp dir is ours from here on: only now may the trap rm -rf it
got="$(sha_of "$STAGE/$RUNTIME_ARCHIVE")"
[ "$got" = "$ARCHIVE_WANT" ] || die "the runtime archive changed while installing: aborting before extracting anything"
tar -xzf "$STAGE/$RUNTIME_ARCHIVE" -C "$RUNTIME_TMP" || die "cannot extract the runtime archive into $RUNTIME_TMP"
[ -f "$RUNTIME_TMP/node" ] && [ ! -L "$RUNTIME_TMP/node" ] || die "the runtime archive holds no regular node binary"
[ -x "$RUNTIME_TMP/node" ] || die "the extracted node is not executable"

"$RUNTIME_TMP/node" -e 'const L=require(process.argv[1]); const p=L.verifyStage(process.argv[2]); if(p.length){console.error(p.join("\n"));process.exit(1)}' "$LIB" "$STAGE" || die "stage verification failed: nothing was installed"
# Applications may contain unrelated desktop entries, so validate its ancestor
# chain only; PREFIX must not contain any undeclared installed entry (runtime/ aside).
"$RUNTIME_TMP/node" -e 'const L=require(process.argv[1]);const fs=require("node:fs"),path=require("node:path");const p=L.checkInstalledLayout(process.argv[2]);for(let d=path.resolve(process.argv[3]);;d=path.dirname(d)){try{if(fs.lstatSync(d).isSymbolicLink())p.push(d+" is a symlink")}catch(e){if(e.code!=="ENOENT")throw e}if(path.dirname(d)===d)break}if(p.length){console.error(p.join("\n"));process.exit(1)}' "$LIB" "$PREFIX" "$APPS" || die "unsafe installed layout: nothing was installed"
# K3-09 M-INST5: PREFIX, APPS and every parent are proven to be real directories (no link anywhere in the chain), so the
# trap may now clean up after a later failure. The uninstall path above never sets this: it creates no temp file at all, so
# a refusal there must leave PREFIX and APPS untouched.
CLEAN_OK=1

RETIRED="$("$RUNTIME_TMP/node" -e 'process.stdout.write(require(process.argv[1]).RETIRED_ALL_FILES.join(" "))' "$LIB")" || die "cannot read the retired file list: nothing was installed"

# the closed set is now proven: the receipt names exactly lib.cjs' STAGED files
INSTALL_FILES=""
for f in $names; do [ "$f" = "$RUNTIME_ARCHIVE" ] || INSTALL_FILES="$INSTALL_FILES $f"; done

# ---- 4. stage everything in temp files next to the targets, re-verify, then rename -----------
# the .desktop is generated and validated BEFORE any file is replaced
mkdir -p "$PREFIX" "$APPS"
sed -e "s|^Exec=.*|Exec=env KODA_PROJECT_ROOT=$ROOT \"$PREFIX/koda-launcher\"|" \
    -e "s|@INSTALL_DIR@|$PREFIX|g" "$STAGE/$DESKTOP" > "$APPS/.new.$$.$DESKTOP"
if grep -q '@INSTALL_DIR@' "$APPS/.new.$$.$DESKTOP"; then die "unresolved @INSTALL_DIR@ in the .desktop"; fi
if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$APPS/.new.$$.$DESKTOP" || die "the generated .desktop is not valid"
fi

for f in $INSTALL_FILES receipt.json; do
  mkdir -p "$(dirname "$PREFIX/$f")"
  cp "$STAGE/$f" "$PREFIX/$f$TMP_SUFFIX"
  case " $EXEC_FILES " in *" $f "*) chmod 755 "$PREFIX/$f$TMP_SUFFIX" ;; *) chmod 644 "$PREFIX/$f$TMP_SUFFIX" ;; esac
done
# TOCTOU guard: what was copied is what the receipt names
for f in $INSTALL_FILES; do
  want="$(printf '%s\n' "$parsed" | sed -n "s|^$(printf '%s' "$f" | sed 's/[.]/\\./g') \\([0-9a-f]\\{64\\}\\)\$|\\1|p")"
  [ "$(sha_of "$PREFIX/$f$TMP_SUFFIX")" = "$want" ] || die "the copy of $f changed while installing: aborting before replacing anything"
done
chmod 644 "$APPS/.new.$$.$DESKTOP"

for f in $INSTALL_FILES receipt.json; do mv -f "$PREFIX/$f$TMP_SUFFIX" "$PREFIX/$f"; done

# K3-09 M-INST: take away what an earlier release staged and this one retired (lib.cjs RETIRED_ALL_FILES: a closed list of
# relative paths — the two named retirements plus the 0.2.x package trees of M6c-1). Only a plain regular file at exactly
# that path inside PREFIX is removed: a link or a directory was already refused by the layout check above, and the check
# here repeats it so the rm can never follow anything.
# A failing rm must NOT end the script here: under `set -e` that would leave the new files in place beside the old runtime
# (a mixed state). The leftover is harmless (the layout check tolerates exactly these paths) and the next update retries.
remove_retired() {
  for rel in $RETIRED; do
    victim="$PREFIX/$rel"
    if [ -f "$victim" ] && [ ! -L "$victim" ]; then
      if rm -f "$victim"; then
        echo "removed the retired file $rel"
      else
        echo "install.sh: could not remove the retired file $rel (left in place; the next update retries)" >&2
      fi
    fi
  done
  return 0
}
remove_retired
mv -f "$APPS/.new.$$.$DESKTOP" "$APPS/$DESKTOP"

# K2-04 T6: the Koda 0.1 left its own menu entry (com.abitog.AbitoTauri.desktop) and its install stays in place, so after
# updating there would be two «Koda» in the menu. Remove THAT exact file, and only when it is EXACTLY what the 0.1 installer
# wrote: the 0.1 generated it from a fixed template (desktopText) by resolving @INSTALL_DIR@ and rewriting the Exec line, so the
# whole file is rebuilt here from its own Exec line and compared byte for byte. A file the user edited (a comment, another
# Exec, an extra key, CRLF), a link or a directory stays. The 0.1 install itself is never removed.
LEGACY_DESKTOP="com.abitog.AbitoTauri.desktop"
legacy_menu_entry_is_01() {
  f="$1"
  [ -f "$f" ] && [ ! -L "$f" ] || return 1
  [ "$(wc -c < "$f")" -le 4096 ] || return 1
  [ "$(grep -c '^Exec=' "$f")" = 1 ] || return 1
  exec_line="$(sed -n 's/^Exec=//p' "$f")"
  # Exec=env ABITO_PROJECT_ROOT=<root> "<prefix>/abito-island-launcher"
  case "$exec_line" in env\ ABITO_PROJECT_ROOT=*\ \"*/abito-island-launcher\") ;; *) return 1 ;; esac
  launcher="${exec_line##* \"}"; launcher="${launcher%\"}"
  old_prefix="${launcher%/abito-island-launcher}"
  [ -n "$old_prefix" ] || return 1
  # The 0.1 installer only accepted absolute paths made of [A-Za-z0-9_./-] for its prefix and for the project root (safe_path),
  # so a root or prefix with a space, quote, $ or backtick was never written by it: that file is not the 0.1 one.
  old_root="${exec_line#env ABITO_PROJECT_ROOT=}"; old_root="${old_root% \"$launcher\"}"
  for p in "$old_prefix" "$old_root"; do
    case "$p" in /*) ;; *) return 1 ;; esac
    case "$p" in *[!A-Za-z0-9_./-]*) return 1 ;; esac
    case "$p" in *//*|*/./*|*/../*|*/.|*/..|*/) return 1 ;; esac # normalized, as the 0.1 safe_path required
    [ "$p" != "/" ] || return 1
  done
  want="$(mktemp "${TMPDIR:-/tmp}/koda-legacy-entry.XXXXXX")" || return 1
  printf '%s\n' '[Desktop Entry]' 'Type=Application' 'Name=Koda' 'Comment=Koda' "Exec=$exec_line" \
    "Icon=$old_prefix/abito-island.png" 'Terminal=false' 'Categories=Utility;' 'StartupWMClass=Abito-island' > "$want"
  cmp -s "$f" "$want"; rc=$?
  rm -f "$want"
  return $rc
}
if legacy_menu_entry_is_01 "$APPS/$LEGACY_DESKTOP"; then
  if rm -f "$APPS/$LEGACY_DESKTOP"; then LEGACY_REMOVED=1; fi
fi
refresh_desktop_db

# the runtime: atomic rename into place (an old runtime is moved aside, then removed)
# K3-09 M-INST7 (verifier FAIL on M-INST6): the move-aside name is `$RUNTIME_OLD`, i.e. `.runtime.old.<pid>`. A run killed
# with SIGHUP/SIGQUIT/SIGKILL (or a power cut) leaves that exact name behind, and a later run that happens to get the SAME
# pid would `mv` its runtime INTO that existing directory — `mv` nests, it does not fail — and cleanup would then restore
# the stale directory over the working runtime. So the swap REFUSES to start while that name exists: nothing is moved, the
# working runtime stays as it is (the new files are already in place and the layout still verifies), and the user is told
# the one thing to remove. RUNTIME_OLD_OWNED marks the name as ours from the moment this run is the only one that can
# create it.
if [ -e "$RUNTIME_OLD" ] || [ -L "$RUNTIME_OLD" ]; then
  die "$RUNTIME_OLD already exists: a previous run was interrupted before it could put the old runtime back. Remove that directory and run the installer again (the old $PREFIX/runtime was left untouched)"
fi
if [ -e "$PREFIX/runtime" ] || [ -L "$PREFIX/runtime" ]; then
  if [ -d "$PREFIX/runtime" ] && [ ! -L "$PREFIX/runtime" ]; then
    # Armed BEFORE the mv, not after: a trap for INT/TERM/HUP/QUIT runs as soon as the interrupted command returns, i.e.
    # before the following line could set the flag, and an interrupt landing exactly on this rename must still put the old
    # runtime back (M-INST6). The name was just proven free and this run is the only one that can create it from here, so
    # «armed» and «created by this run» are the same thing. cleanup's own `-d` check covers an mv that did not happen.
    RUNTIME_OLD_OWNED=1
    mv "$PREFIX/runtime" "$RUNTIME_OLD" || die "cannot move the old $PREFIX/runtime aside"
  else
    die "$PREFIX/runtime exists and is not a real directory; refusing to replace it"
  fi
fi
mv "$RUNTIME_TMP" "$PREFIX/runtime" || die "cannot move the extracted runtime into $PREFIX/runtime"
if [ -d "$RUNTIME_OLD" ]; then rm -rf "$RUNTIME_OLD"; fi

# ---- 5. report ----------------------------------------------------------------------------------
note ""
note "Installed Koda in $PREFIX"
for f in $INSTALL_FILES; do printf '  %-34s %s\n' "$f" "$(sha_of "$PREFIX/$f")"; done
note "  (+ receipt.json; runtime/ holds the bundled Node + Pi extracted from the verified $RUNTIME_ARCHIVE)"
note "Menu entry: $APPS/$DESKTOP  — «Koda»"
if [ "${LEGACY_REMOVED:-}" = 1 ]; then note "Removed the Koda 0.1 menu entry ($LEGACY_DESKTOP); the 0.1 install in ~/.local/share/abito-island is left in place."; fi
note "Project root: $ROOT"
note ""
note "Launch:"
note "  from the app menu: Koda"
note "  from a terminal:   KODA_PROJECT_ROOT=$ROOT $PREFIX/koda-launcher"
note "  (the launcher takes no arguments and refuses every other KODA_* variable)"
note "Reinstall: run this command again. Uninstall: sh install.sh --uninstall"
note "No other installed app was touched."

#!/bin/bash
# Bounded runner for test-node/*-check.cjs: each check gets a hard wall-clock cap, a V8 heap cap and a virtual-memory cap, in its OWN
# process group that is killed whole on timeout (a plain `timeout` over a pipe left an orphaned node growing to 77 GB).
# Usage: run-node-checks.sh [check.cjs ...]   (default: every *-check.cjs except producer-check.cjs, which is not a test)
# A browser reserves a huge virtual address space, so a browser check gets no -v cap (timeout + V8 heap cap + group kill still apply)
# and a longer one (GEO_CAP_SECONDS, default 420) than a node-only check (CAP_SECONDS, default 120).
# The full sequential run of the default list no longer fits in one sitting on the reference machine (>50 min), so SHARD=i/n
# (optional, 0-based) runs only the checks whose 0-based index modulo n equals i over the same sorted default list: `SHARD=0/2` and
# `SHARD=1/2` together are exactly the whole list, with no overlap. Without SHARD nothing changes.
# `--list` prints what would run, one `<browser|node> <check>` line per check, and runs nothing: it is how the runner check pins the
# browser detection and the shard split without launching 235 node processes.
cd "$(dirname "$0")/apps/desktop-tauri" || exit 2
list=0; files=()
for arg in "$@"; do
  case "$arg" in
    --list) list=1 ;;
    *) files+=("$arg") ;;
  esac
done
# the glob is already sorted and producer-check.cjs is not a test: it is dropped by name, without ls | grep
if [ ${#files[@]} -eq 0 ]; then
  for f in test-node/*-check.cjs; do
    [ -e "$f" ] && [ "$f" != "test-node/producer-check.cjs" ] && files+=("$f")
  done
fi
# SHARD is validated before anything runs: a typo must not leave half the suite untested in silence.
n=1; shard_i=0
if [ -n "$SHARD" ]; then
  shard_i=${SHARD%%/*}; n=${SHARD#*/}
  if [ "$shard_i" = "$SHARD" ] || ! [[ $shard_i =~ ^[0-9]+$ && $n =~ ^[0-9]+$ ]]; then
    echo "SHARD expects <i>/<n> with 0 <= i < n (0-based), got '$SHARD'" >&2; exit 2
  fi
  # Text first, arithmetic never: leading zeros are stripped by expansion (an all-zero component becomes `0`) and a component of more
  # than 6 digits is refused — `10#18446744073709551616` wraps to 0 in Bash's 64-bit arithmetic and would silently run shard 0.
  si=${shard_i#"${shard_i%%[!0]*}"}; sn=${n#"${n%%[!0]*}"}
  [ -z "$si" ] && si=0; [ -z "$sn" ] && sn=0
  if [ ${#si} -gt 6 ] || [ ${#sn} -gt 6 ]; then
    echo "SHARD expects <i>/<n> with 0 <= i < n (0-based), got '$SHARD'" >&2; exit 2
  fi
  # DECIMAL, explicitly: Bash arithmetic reads a leading zero as octal, so 010 would mean eight and 08 would be an arithmetic error.
  shard_i=$((10#$si)); n=$((10#$sn))
  if [ "$n" -lt 1 ] || [ "$shard_i" -ge "$n" ]; then
    echo "SHARD expects <i>/<n> with 0 <= i < n (0-based), got '$SHARD'" >&2; exit 2
  fi
fi
selected=(); idx=0
for f in "${files[@]}"; do
  [ $((idx % n)) -eq "$shard_i" ] && selected+=("$f")
  idx=$((idx + 1))
done
fail=0
for f in "${selected[@]}"; do
  # checks that launch a browser reserve a huge virtual address space: no -v cap for them (timeout + V8 heap cap + group kill still apply).
  # The check's own source is what decides, and `island-geometry-harness` counts as a browser: a check that reaches Chromium only
  # through the shared harness (no `chromium`/`playwright` of its own) was getting the 6 GB -v cap and every launch died with
  # «browserType.launch: Target page, context or browser has been closed». Transitive require-graph detection is deliberately out of
  # scope: three literal names, one grep per check.
  if grep -qE "chromium|playwright|island-geometry-harness" "$f" 2>/dev/null; then vcap=unlimited; cap=${GEO_CAP_SECONDS:-420}; kind=browser; else vcap=6291456; cap=${CAP_SECONDS:-120}; kind=node; fi
  if [ "$list" = 1 ]; then echo "$kind $f"; continue; fi
  out=$(ulimit -v $vcap; setsid timeout --kill-after=5 "$cap" node --max-old-space-size=2048 "$f" 2>&1); rc=$?
  if [ $rc -ne 0 ]; then fail=$((fail+1)); echo "FAIL($rc) $f"; echo "$out" | grep -m3 "FAIL\|Error\|FATAL" | cut -c1-200; fi
done
[ "$list" = 1 ] && exit 0
echo "node-checks: ${#selected[@]} run, $fail failed"; exit $fail

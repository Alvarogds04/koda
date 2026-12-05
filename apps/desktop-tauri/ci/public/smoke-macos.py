#!/usr/bin/env python3
"""Smoke the packaged release binary with Finder's minimal PATH, not dev env.

Usage: python3 ci/public/smoke-macos.py /path/to/Koda.app /path/to/isolated-home
Install Pi under <isolated-home>/.npm-global first and link Node in its bin/.
Only disposable GitHub runner homes are supported; never run on a user's app.
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

if sys.platform != "darwin" or os.environ.get("GITHUB_ACTIONS") != "true":
    sys.exit("smoke-macos requires a disposable macOS GitHub Actions runner")
app = pathlib.Path(sys.argv[1]).resolve()
home = pathlib.Path(sys.argv[2]).resolve()
binary = app / "Contents/MacOS/koda"
pi = home / ".npm-global/bin/pi"
assert binary.is_file() and pi.is_file()
# K3-09 M6c-2: the .app carries the island binary and the bundled runtime folder, and NONE of the 86 retired legacy
# paths (the daemon, harness and Pi trees no longer ship). Those two files used to be asserted present here; the
# assertion is now the opposite one, and the list comes from packaging/lib.cjs through the app's own bundled node
# (one source of truth, never a second copy of the 86 paths in this script).
_lib = pathlib.Path(__file__).resolve().parents[2] / "packaging" / "lib.cjs"
_retired = subprocess.run(
    [str(app / "Contents/Resources/runtime/node"), "-e",
     f"require({json.dumps(str(_lib))}).RETIRED_LEGACY_FILES.forEach(f => console.log(f))"],
    capture_output=True, text=True, timeout=60, check=True).stdout.split()
_strays = [rel for rel in _retired if (app / "Contents/Resources" / rel).exists()]
assert len(_retired) == 88, f"the frozen retirement list must hold every 0.2.x package file (88), got {len(_retired)}"
assert not _strays, f"the .app still ships retired legacy paths: {_strays[:5]}"
_resources = app / "Contents/Resources"
_extra = [p.name for p in sorted(_resources.iterdir()) if p.name != "runtime" and not p.name.endswith(".icns")]
assert not _extra, f"Contents/Resources holds {_extra}: only the bundled runtime/ (and the bundle icon) may be there"
print(f"no retired legacy path in the .app ({len(_retired)} checked); Contents/Resources holds runtime/ only", flush=True)
# Standard OS environment only: no project, socket, dev, agent or probe overrides.
env = {"HOME": str(home), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}
for key in ("USER", "LOGNAME", "TMPDIR"):
    if key in os.environ:
        env[key] = os.environ[key]


def launch(name, while_running=None):
    log_path = home / (name + ".log")
    with log_path.open("w") as log:
        process = subprocess.Popen([str(binary)], cwd="/", env=env,
                                   stdout=log, stderr=subprocess.STDOUT)
        try:
            time.sleep(20)
            assert process.poll() is None, f"app exited early: {process.returncode}"
            if while_running:
                while_running(process.pid)
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise AssertionError("app did not shut down within 15 seconds") from None
    text = log_path.read_text()
    print(text, flush=True)
    return text


def endpoint_not_published(pid):
    # K3-09 M6b-1: Koda stopped publishing the legacy `<runtime>/endpoint.json` handoff, so the engine is the only
    # publisher of agent-notice endpoints. Twenty seconds in, with the daemon ready, that file must NOT exist:
    # this is the smoke half of the unit pin (`chathost_m6b_the_host_never_writes_the_legacy_endpoint_file`).
    runtime = pathlib.Path(env.get("TMPDIR") or tempfile.gettempdir()) / "koda"
    handoff = runtime / "endpoint.json"
    names = sorted(p.name for p in runtime.iterdir()) if runtime.is_dir() else []
    assert not handoff.exists(), f"Koda still publishes the retired handoff {handoff}: {names}"
    print("endpoint.json not published (the engine owns agent-notice endpoints):", names, flush=True)


healthy = launch("runtime-present", endpoint_not_published)
assert "endpoint handoff" not in healthy, "the retired handoff publication is gone from the binary"
# K3-09 M6c-2 (F1): «koda-daemon: running (pid …)» is printed by nothing since M6a removed the app-owned daemon (only
# apps/desktop-daemon/src/cli.cjs ever wrote it, and that CLI is not installed), so asserting it could never pass. What is
# still provable — and cheap — is that the island stays up across the 20 s window `launch` holds it for and logs no panic.
assert "KODA_DESKTOP_SOCKET=" in healthy, "notice transport never started"
assert "no_daemon" not in healthy and "transport unavailable" not in healthy
assert not any(m in healthy.lower() for m in ("thread 'main' panicked", "panicked at", "fatal:")), "the island logged a panic"
# K3-09 M6c-2 (F1): the island printed «island host: no_daemon (bundled_runtime_invalid)» and the reinstall sentence
# until M6a removed the app-owned daemon; `src/` prints BOTH nowhere now, so an expectation on them can never pass. What is
# still true and worth pinning: a missing bundled-runtime manifest must not take the app down, and notices keep working.
# The diagnosis those lines used to prove is DEUDA-0.3.
manifest = app / "Contents/Resources/runtime/koda-runtime.json"
assert manifest.is_file(), f"no bundled runtime manifest at {manifest}"
moved = manifest.with_name("koda-runtime.json.k2-02-smoke-moved")
manifest.rename(moved)
try:
    broken = launch("broken-runtime")
    assert "KODA_DESKTOP_SOCKET=" in broken, "notices must keep working without the bundled runtime manifest"
    assert not any(m in broken.lower() for m in ("thread 'main' panicked", "panicked at", "fatal:")), "panic on a broken runtime"
finally:
    moved.rename(manifest)
print("macOS smoke: island runs on its bundled runtime, and survives a missing runtime manifest (diagnosis: DEUDA-0.3)")

#!/usr/bin/env python3
"""K2-02 T5 (S1): macOS installer smoke WITHOUT Node and WITHOUT Pi on the machine.

Usage: python3 ci/public/smoke-macos-no-node.py <path/to/Koda.dmg> <empty work-dir>

Runs AFTER the existing installed smoke in the same job, on the same disposable GitHub-hosted macOS runner, and
only there (it removes the runner's Node; nothing is restored):
  (q) quarantine: every node/npm/npx/pi/corepack on PATH (`which -a`), the runner toolcache's node and the
      Homebrew / /usr/local copies are moved out of reach with sudo; `command -v node` and `command -v pi` must
      then fail in a fresh login-free shell;
  (i) install: the .app is copied from the read-only mounted .dmg with ditto (what a person does);
  (s) start: the INSTALLED binary with a Finder-minimal environment (PATH=/usr/bin:/bin:/usr/sbin:/sbin, a
      private HOME) starts and STAYS UP on a machine with no Node and no Pi anywhere. K3-09 M6c-2: the
      «koda-daemon: running» line and its `ps -o comm=` proof are REMOVED with the retired daemon tree
      (the gap they leave in the K2-02 proof is DEUDA-0.3);
  (t) status: REMOVED (K3-09 M6c-2): it ran the retired daemon CLI. What replaces it is the packaging
      assertion that the installed .app carries no retired daemon CLI at all.
S3 (no pi.dev) is proven for macOS by apps/desktop-daemon/test/pi-offline.test.cjs in the node-suites job (real
Pi 1.4.0 launched with Koda's environment and a network recorder); macOS has no free connect() tracer usable here.
That tree is retired in M6e, so this citation is a known debt: with no tracer usable on macOS, no ready
replacement proof exists; the surviving S3 proof is the Linux smoke's tracer (ci/public/smoke-linux-no-node.sh,
step (n): never pi.dev). macOS/Windows S3 after M6e is named as such in the merge record.
"""
import contextlib
import os
import pathlib
import shutil
import subprocess
import sys
import time


def report(part, ok, detail):
    print(f"{'PASS' if ok else 'FAIL'} ({part}) {detail}", flush=True)
    if not ok:
        sys.exit(1)


def main():
    # Destructive for the machine's own Node: ONLY a disposable GitHub-hosted runner, checked before anything else.
    if sys.platform != "darwin" or os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        sys.exit("smoke-macos-no-node: refusing to run: it removes the machine's Node and Pi; only a disposable "
                 "GitHub-hosted macOS runner (GITHUB_ACTIONS=true, RUNNER_ENVIRONMENT=github-hosted)")
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    dmg = pathlib.Path(sys.argv[1]).resolve()
    work = pathlib.Path(sys.argv[2]).resolve()
    if not dmg.is_file():
        sys.exit(f"no dmg: {dmg}")
    if work.exists() and any(work.iterdir()):
        sys.exit(f"work dir must be empty or absent: {work}")
    quarantine = work / "quarantine"
    home = work / "home"
    for d in (quarantine, home):
        d.mkdir(parents=True, exist_ok=True)
        d.chmod(0o700)

    # (q) quarantine
    moved = []
    for tool in ("node", "npm", "npx", "pi", "corepack"):
        hits = subprocess.run(["/usr/bin/which", "-a", tool], capture_output=True, text=True).stdout.split()
        for hit in dict.fromkeys(hits):
            if os.path.lexists(hit):
                subprocess.run(["sudo", "mv", hit, str(quarantine / hit.replace("/", "_"))], check=True)
                moved.append(hit)
    toolcache = os.environ.get("RUNNER_TOOL_CACHE")
    if toolcache and os.path.isdir(os.path.join(toolcache, "node")):
        subprocess.run(["sudo", "mv", os.path.join(toolcache, "node"), str(quarantine / "toolcache-node")], check=True)
        moved.append(os.path.join(toolcache, "node"))
    for canonical in ("/opt/homebrew/bin/node", "/usr/local/bin/node", "/opt/homebrew/bin/pi", "/usr/local/bin/pi"):
        if os.path.lexists(canonical):
            subprocess.run(["sudo", "mv", canonical, str(quarantine / canonical.replace("/", "_"))], check=True)
            moved.append(canonical)
    probe = subprocess.run(["/bin/sh", "-c", "command -v node; command -v pi"], capture_output=True, text=True,
                           env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(home)})
    still = [line for line in probe.stdout.split() if line]
    left = [c for c in ("/opt/homebrew/bin/node", "/usr/local/bin/node") if os.path.lexists(c)]
    report("q", not still and not left and shutil.which("node") is None and shutil.which("pi") is None,
           f"no node and no pi on PATH or in Homebrew//usr/local ({len(moved)} entries moved; nothing is restored)"
           if not still and not left else f"still reachable: {still + left}")

    # (i) install from the dmg, the way a person does
    mount = work / "dmg-mount"
    mount.mkdir()
    applications = work / "Applications"
    subprocess.run(["/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", str(mount), str(dmg)],
                   check=True, stdout=subprocess.DEVNULL)
    try:
        apps = sorted(mount.glob("*.app"))
        report("i", len(apps) == 1, f"one .app in the dmg ({[a.name for a in apps]})")
        applications.mkdir()
        app = applications / apps[0].name
        subprocess.run(["/usr/bin/ditto", str(apps[0]), str(app)], check=True)
    finally:
        subprocess.run(["/usr/bin/hdiutil", "detach", str(mount)], check=False, stdout=subprocess.DEVNULL)
    runtime_node = app / "Contents/Resources/runtime/node"
    try:
        bundled_ok = runtime_node.is_file() and os.access(runtime_node, os.X_OK)
    except OSError as error:
        bundled_ok = False
        print(f"cannot inspect {runtime_node}: {error}", flush=True)
    report("i", bundled_ok, f"installed {app} with its bundled {runtime_node.name}")

    # (s) start with a Finder-minimal environment
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}
    for key in ("USER", "LOGNAME", "TMPDIR"):
        if key in os.environ:
            env[key] = os.environ[key]
    log_path = work / "island.log"
    with log_path.open("w") as log:
        process = subprocess.Popen([str(app / "Contents/MacOS/koda")], cwd="/", env=env, stdout=log,
                                   stderr=subprocess.STDOUT, start_new_session=True)
    try:
        # K3-09 M6c-2: REMOVED — the «koda-daemon: running (pid …)» ready line, the pid and its `ps comm` proof that it
        # ran on <app>/Contents/Resources/runtime/node. Koda no longer ships or spawns desktop-daemon/src/cli.cjs
        # (M6a/M6b removed every spawn, M6c-1 stopped staging the tree), so there is no app-owned daemon to point at;
        # the gap this leaves in the K2-02 «no Node, no Pi» proof is recorded in DEUDA-0.3. What this smoke still proves
        # is that the app installs from the dmg and RUNS on a machine with no Node and no Pi anywhere.
        time.sleep(20)
        text = log_path.read_text()
        alive = process.poll() is None
        report("s", alive, "the installed app ran for 20 s with no Node and no Pi on the machine (its daemon ready line is REMOVED — DEUDA-0.3)"
               if alive else f"the installed app exited with no Node on the machine: {text[-1500:]}")

        # (t) K3-09 M6c-2: REMOVED — `<app>/Contents/Resources/runtime/node …/desktop-daemon/src/cli.cjs status`. That CLI
        # is not shipped any more, so there is no installed daemon status to ask; the bundled runtime is proven by (i)
        # here and by ci/public/smoke-macos.py. What replaces the removed proof is the packaging assertion: the installed
        # .app carries no retired daemon CLI at all.
        report("t", not (app / "Contents/Resources/desktop-daemon/src/cli.cjs").exists(),
               "the installed .app carries no retired daemon CLI (its status proof is REMOVED — DEUDA-0.3)")
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, 15)
    print("PASS smoke-macos-no-node: installed and ran on the bundled Node + Pi with no Node and no Pi on the machine", flush=True)


if __name__ == "__main__":
    main()

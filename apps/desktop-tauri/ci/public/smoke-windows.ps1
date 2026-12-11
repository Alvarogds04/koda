# Full installed-runtime smoke. Only the disposable GitHub-hosted Windows runner.
param([Parameter(Mandatory = $true)][string]$Setup)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Installed smoke requires a disposable GitHub-hosted Windows runner'
}
$root = Join-Path $env:RUNNER_TEMP 'abito-installed-smoke'
if (Test-Path -LiteralPath $root) { throw 'Smoke root already exists; refusing to reuse state' }
New-Item -ItemType Directory -Path $root | Out-Null
$install = Join-Path $root 'installed'
$workspace = Join-Path $root 'workspace'
$nodeDir = Join-Path $root 'node'
$roaming = Join-Path $root 'roaming'
$empty = Join-Path $root 'empty'
foreach ($dir in @($workspace, $nodeDir, $roaming, $empty)) { New-Item -ItemType Directory -Path $dir | Out-Null }
$node = Join-Path $nodeDir 'node.exe'
Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination $node
# Pi is a real package, isolated from the runner's global npm prefix. No model call.
& npm.cmd install --global --prefix (Join-Path $roaming 'npm') '@earendil-works/pi-coding-agent@1.4.0'
if ($LASTEXITCODE -ne 0) { throw 'Isolated Pi installation failed' }
$localData = [Environment]::GetFolderPath('LocalApplicationData')
$islandData = Join-Path $localData 'com.abitog.Koda'
if (Test-Path -LiteralPath $islandData) { throw 'Runner already has island user data; refusing smoke against existing state' }
if (Test-Path -LiteralPath (Join-Path $localData 'Koda')) { throw 'Runner already has island runtime data; refusing reuse' }
$originalEnv = @{}
foreach ($key in @('PATH', 'HOME', 'USERPROFILE', 'KODA_ISLAND_EXE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'KODA_PROJECT_ROOT', 'KODA_ISLAND_DIR', 'KODA_DESKTOP_SOCKET')) {
    $originalEnv[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
}
$process = $null
function Show-SmokeDiagnostics {
    Write-Host 'Installed smoke diagnostics (no session/token/config contents)'
    if ($null -ne $script:process) {
        Write-Host "Island pid=$($script:process.Id), exited=$($script:process.HasExited)"
    }
    $logs = @(Get-ChildItem -LiteralPath $root -Filter '*.log' -File)
    foreach ($log in $logs) {
        Write-Host "--- $($log.Name) ---"
        Get-Content -LiteralPath $log.FullName -Tail 80 | ForEach-Object { Write-Host $_ }
    }
    Write-Host 'The app-owned daemon inherits island stderr; generic startup exceptions have a redacted diagnostic suffix.'
    foreach ($dir in @((Join-Path $env:LOCALAPPDATA 'Koda'), (Join-Path $env:LOCALAPPDATA 'Koda/runtime'), (Join-Path $env:LOCALAPPDATA 'Koda/notices'))) {
        if (Test-Path -LiteralPath $dir) {
            Write-Host "Directory: $dir"
            Get-ChildItem -LiteralPath $dir -Force | Select-Object Name,Length,Mode | Format-Table | Out-String | Write-Host
            try { Write-Host "ACL: $((Get-Acl -LiteralPath $dir).Sddl)" } catch { Write-Host 'ACL diagnostic unavailable' }
        } else { Write-Host "Directory absent: $dir" }
    }
    Write-Host 'No separate daemon.log/failure-record writer is used by the app-owned daemon; session.json is deliberately not printed.'
}
function Wait-For([scriptblock]$Condition, [string]$Description) {
    $deadline = [DateTime]::UtcNow.AddSeconds(40)
    do {
        if (& $Condition) { return }
        if ($null -ne $script:process -and $script:process.HasExited) { throw "Island exited while waiting for $Description" }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $Description"
}
function Assert-Island-Stays([string]$Mode, [int]$Seconds) {
    # K3-09 M6c-2 (F1): nothing prints «koda-daemon: running» since M6a removed the app-owned daemon, so «the app is up» is
    # a real stay-up window plus a log without a panic marker — never a first poll.
    Start-Sleep -Seconds $Seconds
    if ($script:process.HasExited) { throw "Island exited inside the $Seconds s stay-up window ($Mode)" }
    if ((Get-Content -Raw -LiteralPath (Join-Path $root "$Mode.stderr.log")) -match "thread 'main' panicked|panicked at") { throw "Island logged a panic ($Mode)" }
}
function Stop-Island {
    if ($null -ne $script:process) {
        if (-not $script:process.HasExited) { $script:process.Kill($true) }
        if (-not $script:process.WaitForExit(10000)) { throw 'Owned island did not exit' }
        $script:process.Dispose()
        $script:process = $null
    }
}
function Start-Island([string]$Mode) {
    # The ready scenario must prove the real default profile ACL works. Never
    # rewrite it to make the test pass. Missing-runtime scenarios use fresh roots.
    $ready = $Mode -eq 'ready' -or $Mode -eq 'explicit-root'
    $data = if ($ready) { $localData } else { Join-Path $root $Mode }
    if (-not $ready) {
        New-Item -ItemType Directory -Path $data | Out-Null
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl = [System.Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($sid)
        $acl.SetAccessRuleProtection($true, $false)
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $data -AclObject $acl
    }
    $env:LOCALAPPDATA = $data
    $env:APPDATA = if ($ready) { $roaming } else { $empty }
    $env:ProgramFiles = $empty
    $systemPath = "$env:SystemRoot\System32;$env:SystemRoot"
    $env:PATH = "$nodeDir;$systemPath"
    if ($Mode -eq 'explicit-root') { $env:KODA_PROJECT_ROOT = $workspace }
    else { Remove-Item Env:KODA_PROJECT_ROOT -ErrorAction SilentlyContinue }
    Remove-Item Env:KODA_ISLAND_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:KODA_DESKTOP_SOCKET -ErrorAction SilentlyContinue
    $script:process = Start-Process -FilePath (Join-Path $install 'koda.exe') -WorkingDirectory $workspace -PassThru `
        -RedirectStandardOutput (Join-Path $root "$Mode.stdout.log") -RedirectStandardError (Join-Path $root "$Mode.stderr.log")
    # A forced stop can leave the previous process's metadata. Wait for this
    # launch to publish its own record; existence alone is not readiness.
    Wait-For {
        try {
            $candidate = Get-Content -Raw -LiteralPath (Join-Path $data 'Koda/notices/endpoint.json') | ConvertFrom-Json
            return $candidate.pid -eq $script:process.Id
        } catch { return $false }
    } "$Mode receiver metadata"
    $metadata = Get-Content -Raw -LiteralPath (Join-Path $data 'Koda/notices/endpoint.json') | ConvertFrom-Json
    if ($metadata.pid -ne $script:process.Id) { throw 'Receiver metadata does not belong to installed island process' }
}
try {
    # R1-001/F2: plant a complete 0.2.x installation BEFORE the installer runs — the real upgrade case: its install section
    # retires exactly these frozen paths (lib.cjs RETIRED_ALL_FILES = 88: RETIRED_FILES + RETIRED_LEGACY_FILES) and the
    # closed-set comparison below proves it.
    $retiredFiles = @(& $node -e 'const L=require("./packaging/lib.cjs"); L.RETIRED_ALL_FILES.forEach(f => console.log(f))')
    if ($LASTEXITCODE -ne 0 -or $retiredFiles.Count -ne 88) { throw "Cannot read the 88 RETIRED_ALL_FILES from packaging/lib.cjs (got $($retiredFiles.Count))" }
    $legacyDirs = @(& $node -e 'const L=require("./packaging/lib.cjs"); L.RETIRED_LEGACY_DIRS.forEach(d => console.log(d))')
    if ($LASTEXITCODE -ne 0 -or $legacyDirs.Count -eq 0) { throw 'Cannot read RETIRED_LEGACY_DIRS from packaging/lib.cjs' }
    New-Item -ItemType Directory -Force -Path $install | Out-Null
    foreach ($rel in $retiredFiles) {
        $dest = Join-Path $install $rel
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        [IO.File]::WriteAllText($dest, 'planted 0.2.x package file')
    }
    $setupProcess = Start-Process -FilePath (Resolve-Path -LiteralPath $Setup).Path -ArgumentList @('/S', "/D=$install") -PassThru -Wait
    if ($setupProcess.ExitCode -ne 0) { throw "Installer failed: $($setupProcess.ExitCode)" }
    # Exact file set from the same closed lists as staging, without a parallel payload list.
    $expectedJson = & $node -e 'const s=require("./packaging/windows/stage-runtime.cjs"); console.log(JSON.stringify([...s.BINARY_FILES,...s.RUNTIME_FILES,"uninstall.exe"].sort()))'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot load expected installed file set' }
    $expected = @($expectedJson | ConvertFrom-Json)
    # K2-02: the bundled Node+Pi under runtime/ ships as one verified archive; ci/public/smoke-windows-runtime.ps1 proves it.
    $actual = @(Get-ChildItem -LiteralPath $install -File -Recurse | ForEach-Object { [IO.Path]::GetRelativePath($install, $_.FullName).Replace('\', '/') } | Where-Object { -not $_.StartsWith('runtime/') } | Sort-Object)
    if (@(Compare-Object $expected $actual).Count -ne 0) { throw 'Installed payload differs from closed file set' }
    foreach ($file in $expected) {
        if ($file -eq 'uninstall.exe') { continue }
        $source = if ($file.EndsWith('.exe') -or $file -eq 'abito-install.json') { Join-Path $PWD "dist/$file" } else { Join-Path $PWD "dist/windows-runtime/$file" }
        if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath (Join-Path $install $file)).Hash) { throw "Installed hash mismatch: $file" }
    }
    # R1-001: the upgrade retired every frozen path (the closed-set comparison above already refuses an extra file).
    $leftBehind = @($retiredFiles | Where-Object { Test-Path -LiteralPath (Join-Path $install $_) })
    if ($leftBehind.Count -ne 0) { throw "Installer left retired package files: $($leftBehind -join ', ')" }
    Write-Host "PASS the upgrade retired all $($retiredFiles.Count) package files of the planted 0.2.x installation"
    Start-Island 'ready'
    Assert-Island-Stays 'ready' 5
    # K2-01a: the installed island shows a top-level window and builds its tray (a person must still SEE them).
    Wait-For { (Get-Process -Id $script:process.Id).MainWindowHandle -ne [IntPtr]::Zero } 'installed island window'
    if ((Get-Content -Raw -LiteralPath (Join-Path $root 'ready.stderr.log')) -match 'tray unavailable:') { throw 'Installed island could not build its tray' }
    Write-Host 'PASS installed island owns a top-level window and built its tray (no «tray unavailable:»)'
    # K3-09 M6c-2: REMOVED — the installed daemon status (`desktop-daemon/src/cli.cjs status`) and the installed hook Stop
    # stage (`desktop-harness/bin/koda-hook.cjs`). Neither tree ships any more, so there is nothing installed to run: the
    # packaging contract (closed set above, 88 retired paths absent, the upgrade pinned below) replaces both proofs, and the
    # K2-02 «no Node, no Pi» gap they leave is DEUDA-0.3.
    Stop-Island

    # K3-09 M6c-2: REMOVED — the HU-047 installed-hook stage (claude/codex/copilot/status-line/Pi installs out of
    # `desktop-harness/bin/koda-hook.cjs`, ACL refusals included), together with the behaviour suite that tested it.
    # That CLI is no longer shipped, so there is nothing installed left to run. The surviving unit checks
    # (apps/desktop-tauri/test-node/packaging-check.cjs) are NARROWER: the closed packaging-stage set, the retired-file
    # list and the installed-layout gate around packaging/lib.cjs. They prove no installer behaviour, and none of the ACL
    # refusals the hook installers used to be tested for: those behaviour proofs are NO LONGER COVERED anywhere, not even
    # at unit level. That loss is named debt (together with the K2-02 «no Node, no Pi» gap, DEUDA-0.3), and neither this
    # smoke nor the unit checks are an installed-copy proof. The harness tree's own hook suites
    # (apps/desktop-harness/test/*.cjs) retire with that tree in M6e.
    Start-Island 'explicit-root'
    Assert-Island-Stays 'explicit-root' 5
    Write-Host 'PASS installed receiver with an explicit Windows project root (the island stayed up)'
    Stop-Island
    $runtimeFailures = [System.Collections.Generic.List[string]]::new()
    # K2-02 (K3-09 M6c-2 F1): the island printed «island host: no_daemon (bundled_runtime_invalid)» and the reinstall
    # sentence until M6a removed the app-owned daemon; `src/` prints BOTH nowhere now, so an expectation on them can never
    # pass. What is still true and worth pinning: a missing bundled-runtime manifest must not take the app down. The
    # diagnosis those two lines used to prove is DEUDA-0.3.
    foreach ($case in @(
        @{ mode = 'broken-runtime' }
    )) {
        $manifest = Join-Path $install 'runtime\koda-runtime.json'
        $moved = "$manifest.k2-02-smoke-moved"
        try {
            Rename-Item -LiteralPath $manifest -NewName (Split-Path -Leaf $moved)
            Start-Island $case.mode
            Assert-Island-Stays $case.mode 5
            Write-Host 'PASS installed broken-runtime: the island stays up with the runtime manifest missing (its diagnosis is DEUDA-0.3)'
        } catch {
            $runtimeFailures.Add("$($case.mode): $($_.Exception.Message)")
            Show-SmokeDiagnostics
        } finally {
            try { Stop-Island } finally {
                # Put the shipped manifest back even if Stop-Island throws: the uninstall check below needs the exact shipped set.
                if (Test-Path -LiteralPath $moved) { Rename-Item -LiteralPath $moved -NewName (Split-Path -Leaf $manifest) }
            }
        }
    }
    # R1-001: a file of the person's own inside a legacy directory survives, and so does the (then non-empty) directory.
    $unrelated = Join-Path $install 'desktop-daemon/src/user-note.txt'
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $unrelated) | Out-Null
    [IO.File]::WriteAllText($unrelated, 'must survive uninstall')
    # Island user data (whatever the installed island wrote, plus a planted fixture) must survive uninstall byte for byte.
    # Tauri's Windows Known Folder lookup may use the actual profile or the child LOCALAPPDATA. EBWebView is WebView2's own
    # browser cache (not the person's data) and a lingering msedgewebview2 keeps files there locked (CI 42207296565).
    $islandDataDirs = @($islandData, (Join-Path $env:LOCALAPPDATA 'com.abitog.Koda')) | Select-Object -Unique
    New-Item -ItemType Directory -Force -Path $islandData | Out-Null
    [IO.File]::WriteAllText((Join-Path $islandData 'smoke-user-data.txt'), 'island user data must survive uninstall')
    $islandDataHashes = { @(foreach ($dir in $islandDataDirs) { if (Test-Path -LiteralPath $dir) { Get-ChildItem -LiteralPath $dir -File -Recurse | Where-Object { -not $_.FullName.Contains('\EBWebView\') } | ForEach-Object { "$($_.FullName)=$((Get-FileHash -LiteralPath $_.FullName).Hash)" } } }) -join ';' }
    $userDataBefore = & $islandDataHashes
    $uninstaller = Start-Process -FilePath (Join-Path $install 'uninstall.exe') -ArgumentList '/S' -PassThru -Wait
    if ($uninstaller.ExitCode -ne 0) { throw "Uninstaller failed: $($uninstaller.ExitCode)" }
    Wait-For { -not (Test-Path -LiteralPath (Join-Path $install 'uninstall.exe')) } 'uninstaller completion'
    foreach ($file in $expected) { if (Test-Path -LiteralPath (Join-Path $install $file)) { throw "Uninstall left shipped file: $file" } }
    # R1-001: the uninstaller retires every frozen legacy file too, never recursively (the person's dir stays).
    $stillBehind = @($retiredFiles | Where-Object { Test-Path -LiteralPath (Join-Path $install $_) })
    if ($stillBehind.Count -ne 0) { throw "Uninstall left retired package files: $($stillBehind -join ', ')" }
    if ([IO.File]::ReadAllText($unrelated) -ne 'must survive uninstall') { throw "Uninstall changed the person's file inside a legacy directory" }
    if (-not (Test-Path -LiteralPath (Split-Path -Parent $unrelated))) { throw "Uninstall removed the legacy directory holding the person's file" }
    # F2: where no user file sits, the non-recursive RMDirs take the empty legacy trees with them; only the one holding the
    # person's file (desktop-daemon/src and its parent) stays, which is why $INSTDIR cannot be removed as a whole here.
    $leftoverDirs = @($legacyDirs | Where-Object { (Test-Path -LiteralPath (Join-Path $install $_)) -and -not $unrelated.StartsWith((Join-Path $install $_)) })
    if ($leftoverDirs.Count -ne 0) { throw "Uninstall left retired legacy directories: $($leftoverDirs -join ', ')" }
    Write-Host "PASS preserving uninstall: shipped files and all $($retiredFiles.Count) retired package files removed, the empty legacy trees gone, the person's file and its directory kept, island user data unchanged"
    if ((& $islandDataHashes) -ne $userDataBefore) { throw 'Uninstall changed island user data' }
    if ($runtimeFailures.Count -gt 0) { throw ($runtimeFailures -join '; ') }
    Write-Host 'PASS full install, native runtime, missing runtimes and exact preserving uninstall'
} catch {
    Show-SmokeDiagnostics
    throw
} finally {
    Stop-Island
    foreach ($key in $originalEnv.Keys) { [Environment]::SetEnvironmentVariable($key, $originalEnv[$key], 'Process') }
    # Keep disposable runner logs/data for diagnostics. No recursive user-profile cleanup.
}

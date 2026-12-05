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
    # K3-09 M6c-2: a clean install carries NONE of the 86 retired legacy paths (daemon, harness and Pi trees, which no
    # longer ship). The closed-set comparison above already implies it; this names the list, read from packaging/lib.cjs
    # (one source of truth, never a second copy here) and reuses it for the upgrade case below.
    $retiredFiles = @(& $node -e 'const L=require("./packaging/lib.cjs"); L.RETIRED_LEGACY_FILES.forEach(f => console.log(f))')
    if ($LASTEXITCODE -ne 0 -or $retiredFiles.Count -eq 0) { throw 'Cannot read RETIRED_LEGACY_FILES from packaging/lib.cjs' }
    $retiredInstalled = @($retiredFiles | Where-Object { Test-Path -LiteralPath (Join-Path $install $_) })
    if ($retiredInstalled.Count -ne 0) { throw "Clean install carries retired legacy paths: $($retiredInstalled[0])" }
    Write-Host "PASS clean install carries none of the $($retiredFiles.Count) retired legacy paths"
    Start-Island 'ready'
    Wait-For { (Get-Content -Raw -LiteralPath (Join-Path $root 'ready.stderr.log')) -match 'koda-daemon: running' } 'installed daemon startup'
    # K2-01a: the installed island shows a top-level window and builds its tray (a person must still SEE them).
    Wait-For { (Get-Process -Id $script:process.Id).MainWindowHandle -ne [IntPtr]::Zero } 'installed island window'
    if ((Get-Content -Raw -LiteralPath (Join-Path $root 'ready.stderr.log')) -match 'tray unavailable:') { throw 'Installed island could not build its tray' }
    Write-Host 'PASS installed island owns a top-level window and built its tray (no «tray unavailable:»)'
    # K3-09 M6c-2: REMOVED — the installed daemon status (`desktop-daemon/src/cli.cjs status`, native authenticated
    # session checks) and the installed hook Stop stage (`desktop-harness/bin/koda-hook.cjs` -> exactly one «island:
    # settled notice accepted» line). Neither tree ships any more (M6a/M6b removed every spawn, M6c-1 stopped staging
    # them), so there is nothing installed to run: notices belong to the engine, and the gap this leaves in the K2-02
    # «no Node, no Pi» proof is DEUDA-0.3. What replaces those two proofs here is the packaging contract, asserted on the
    # installed tree: the closed set above is exactly BINARY_FILES, the 86 retired paths are absent, and the next section
    # pins what an upgrade over a planted 0.2.x layout does.
    Write-Host 'PASS installed daemon and hook stages REMOVED with the retired trees (DEUDA-0.3)'
    Stop-Island

    # K3-09 M6c-2: REMOVED — the HU-047 installed-hook stage (claude/codex/copilot/status-line/Pi installs out of
    # `desktop-harness/bin/koda-hook.cjs`, ACL refusals included). That CLI is no longer shipped, so an installed copy
    # cannot install anything; the installers' behaviour stays covered at unit level by apps/desktop-harness/test/*.cjs
    # (ci.yml node-suites), which is not an installed-copy proof and is named as such in the merge record.
    Write-Host 'PASS installed-hook stage REMOVED with the retired harness tree (unit coverage: apps/desktop-harness/test)'

    # HU-047 (REMOVED, K3-09 M6c-2): the installed-hook stage used to install claude/codex/copilot/status-line/Pi hooks
    # out of `desktop-harness/bin/koda-hook.cjs` and check the Windows ACL refusals. That CLI no longer ships, so an
    # installed copy cannot install anything. The installers' own suites (apps/desktop-harness/test/*.cjs, ci.yml
    # node-suites) keep their unit coverage; they are not an installed-copy proof, and that gap is named in the merge
    # record. Nothing of the retired payload is exercised here any more.

    Start-Island 'explicit-root'
    Wait-For { (Get-Content -Raw -LiteralPath (Join-Path $root 'explicit-root.stderr.log')) -match 'koda-daemon: running' } 'explicit Windows root daemon startup'
    Write-Host 'PASS installed receiver and daemon with explicit Windows project root'
    Stop-Island
    $runtimeFailures = [System.Collections.Generic.List[string]]::new()
    # K2-02: an installed Koda ships its own Node and Pi, so it can no longer be «missing» them (the daemon starts on
    # runtime\node.exe even with no Node or Pi on the machine; smoke-windows-runtime.ps1 proves that with both quarantined).
    # Its failure path is a BROKEN bundled runtime: discovery fails closed with bundled_runtime_invalid and the reinstall
    # sentence, and never falls back to a system Node or Pi.
    foreach ($case in @(
        @{ mode = 'broken-runtime'; code = 'island host: no_daemon (bundled_runtime_invalid)'; message = 'La instalación de Koda está dañada: volvé a instalar Koda.' }
    )) {
        $manifest = Join-Path $install 'runtime\koda-runtime.json'
        $moved = "$manifest.k2-02-smoke-moved"
        try {
            Rename-Item -LiteralPath $manifest -NewName (Split-Path -Leaf $moved)
            Start-Island $case.mode
            # Wait for BOTH lines: the code line and the sentence are separate writes, so reading after only one is a race.
            Wait-For { $t = Get-Content -Raw -LiteralPath (Join-Path $root "$($case.mode).stderr.log") -ErrorAction SilentlyContinue; $t -like "*$($case.message)*" -and $t.Contains($case.code) } "$($case.code) + $($case.message)"
            $stderr = Get-Content -Raw -LiteralPath (Join-Path $root "$($case.mode).stderr.log")
            if (-not $stderr.Contains($case.code)) { throw "Missing the code line: $($case.code)" }
            if ($stderr -match 'koda-daemon: running') { throw 'Daemon unexpectedly started on a broken bundled runtime' }
            Write-Host "PASS installed broken-runtime diagnostic: $($case.code) + $($case.message)"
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
    # K3-09 M6c-2: plant a complete 0.2.x payload in $INSTDIR before uninstalling — what an upgrade from a previous
    # release leaves behind. NSIS removes only the files its own payload lists (stage-runtime.cjs AbitoUninstallPayload,
    # driven by abito.nsi), so these stay: that is today's behaviour, written down in packaging/windows/README.md, and
    # the canary after the uninstall turns red the day Windows gains a retirement mechanism.
    foreach ($rel in $retiredFiles) {
        $dest = Join-Path $install $rel
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        [IO.File]::WriteAllText($dest, 'planted 0.2.x package file')
    }
    $unrelated = Join-Path $install 'desktop-daemon/src/user-note.txt'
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
    # K3-09 M6c-2: the planted 0.2.x payload is NOT removed by the uninstaller — nothing in the NSIS payload lists it
    # (abito.nsi: AbitoUninstallPayload + RMDir "$INSTDIR" only when empty). Pinning today's behaviour: if it ever
    # becomes absent, retirement was implemented and this smoke plus packaging/windows/README.md must be tightened.
    $stillPlanted = @($retiredFiles | Where-Object { Test-Path -LiteralPath (Join-Path $install $_) })
    if ($stillPlanted.Count -eq 0) { throw 'NSIS removed the planted 0.2.x payload: retirement is implemented — require absence here and update packaging/windows/README.md' }
    if ([IO.File]::ReadAllText($unrelated) -ne 'must survive uninstall') { throw 'Uninstall changed unrelated file' }
    Write-Host "PASS preserving uninstall: shipped files removed, the planted 0.2.x payload left in place ($($stillPlanted.Count)/$($retiredFiles.Count) files: no Windows retirement mechanism yet — README, DEUDA-0.3), unrelated fixture and island user data unchanged"
    if ((& $islandDataHashes) -ne $userDataBefore) { throw 'Uninstall changed island user data' }
    Write-Host 'PASS preserving uninstall: shipped files removed, unrelated fixture and island user data unchanged'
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

$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $localEnv = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
    if (Test-Path -LiteralPath $localEnv) {
        & $localEnv run.py
    } elseif (Test-Path -LiteralPath '.deps') {
        $runtimePackage = Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' | Sort-Object Version -Descending | Select-Object -First 1
        $runtimePython = if ($runtimePackage) { Join-Path $runtimePackage.InstallLocation 'dependencies/python/python.exe' }
        if (Test-Path -LiteralPath '.deps/python-location.txt') {
            $runtimePython = (Get-Content -LiteralPath '.deps/python-location.txt' -Raw).Trim()
        }
        $env:PYTHONPATH = (Resolve-Path -LiteralPath '.deps').Path
        if ($runtimePython -and (Test-Path -LiteralPath $runtimePython)) {
            & $runtimePython run.py
        } else {
            py -3.12 run.py
        }
    } else {
        py -3.12 -m venv .venv
        if ($LASTEXITCODE) { throw 'Python 3.12 is required.' }
        & $localEnv -m pip install -r requirements.txt
        if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
        & $localEnv run.py
    }
} finally {
    Pop-Location
}

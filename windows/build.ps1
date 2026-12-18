#Requires -Version 7.0
# Build in a fresh directory. Never package the checkout, its installed dependencies or user state.
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Build with Windows x64 PowerShell 7.' }
$repo = Split-Path $PSScriptRoot
$version = (Get-Content -LiteralPath "$repo/package.json" -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid version' }
$name = "PitchReserve-v$version-win-x64.zip"
$build = Join-Path $repo 'build'
$tmp = Join-Path $build ([guid]::NewGuid().ToString('N'))
$stage = Join-Path $tmp 'release'
$app = Join-Path $stage 'app'
$dist = Join-Path $repo 'dist'
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

function Assert-Digest($file, $expected) {
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $expected) { throw 'Runtime digest mismatch' }
}
function New-PitchIcon($file) {
    Add-Type -AssemblyName System.Drawing
    $bitmap = [Drawing.Bitmap]::new(64,64)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $pen = [Drawing.Pen]::new([Drawing.Color]::White, 3)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([Drawing.Color]::FromArgb(13,105,76))
    $g.DrawRectangle($pen, 6, 10, 52, 44)
    $g.DrawLine($pen,32,10,32,54)
    $g.DrawEllipse($pen,23,23,18,18)
    $g.DrawRectangle($pen,6,23,8,18)
    $g.DrawRectangle($pen,50,23,8,18)
    $icon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
    $output = [IO.File]::Create($file)
    try { $icon.Save($output) } finally {
        $output.Dispose(); $icon.Dispose(); $pen.Dispose(); $g.Dispose(); $bitmap.Dispose()
    }
}

New-Item -ItemType Directory -Path "$app/scripts",$dist -Force | Out-Null
Push-Location $repo
try {
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    Copy-Item -LiteralPath $node -Destination "$app/node.exe"
    Assert-Digest "$app/node.exe" '48D1892809AC34D21AED7B21B3FBF6D6A4273B34A6637215E02F2D8FCEFCB38E'
    Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/nodejs/node/v24.24.0/LICENSE' -OutFile "$app/NODE-LICENSE.txt"
    Assert-Digest "$app/NODE-LICENSE.txt" '0D3371E921EA91519C5FB046F169EB2FB3AC3A9CEE53D06A7E87604425DC491B'

    $sources = git ls-files -- 'src/*.ts'
    if ($LASTEXITCODE -or !$sources) { throw 'Cannot list tracked runtime sources' }
    foreach ($file in $sources + @('package.json','package-lock.json','scripts/windows-server.ts','public/index.html','public/app.js','public/style.css')) {
        $destination = Join-Path $app $file
        New-Item -ItemType Directory -Path (Split-Path $destination) -Force | Out-Null
        Copy-Item -LiteralPath $file -Destination $destination
    }
    Copy-Item -LiteralPath "$PSScriptRoot/README.txt" -Destination $stage
    Push-Location $app
    try {
        npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund --no-bin-links --registry=https://registry.npmjs.org/
        if ($LASTEXITCODE) { throw 'Production dependency install failed' }
        $packages = Get-ChildItem -Force -LiteralPath node_modules | Where-Object Name -NotIn '.package-lock.json','playwright','playwright-core'
        if ($packages) { throw 'Unexpected production dependency' }
    } finally { Pop-Location }

    $manifest = Join-Path $tmp 'manifest.txt'
    $files = Get-ChildItem -LiteralPath $app -Recurse -File -Force
    $files | ForEach-Object {
        $relative = [IO.Path]::GetRelativePath($app,$_.FullName)
        if ($_.LinkType -or $relative -match '(^|\\)(\.local|\.env.*|\.git|profiles|credentials|logs)(\\|$)|\.(db|sqlite.*|key|pem|pfx|log)$') {
            throw 'Unexpected application file'
        }
        (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash + ' ' + $relative
    } | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
    New-PitchIcon "$tmp/pitch.ico"
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /debug- /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll "/resource:$manifest,manifest" "/win32icon:$tmp\pitch.ico" "/out:$stage\PitchReserve.exe" "$PSScriptRoot\Launcher.cs"
    if ($LASTEXITCODE) { throw 'Launcher compilation failed' }
    [IO.Compression.ZipFile]::CreateFromDirectory($stage,"$tmp/$name",[IO.Compression.CompressionLevel]::Optimal,$false)
    $hash = (Get-FileHash -LiteralPath "$tmp/$name" -Algorithm SHA256).Hash.ToLowerInvariant()
    Copy-Item -LiteralPath "$tmp/$name" -Destination "$dist/$name" -Force
    # Use the same byte representation on Windows and on the Linux release runner.
    [IO.File]::WriteAllText("$dist/SHA256SUMS.txt", "$hash  $name" + [char]10, [Text.Encoding]::ASCII)
    Write-Output "Built $name ($($files.Count) verified files) SHA256 $hash"
} finally {
    Pop-Location
    if ((Split-Path (Resolve-Path -LiteralPath $tmp).Path) -eq $build -and (Split-Path -Leaf $tmp) -match '^[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $tmp -Recurse -Force
    }
}

# Chuẩn bị máy để chạy Zalo Auto-Vote. setup\prepare.cmd gọi khi setup\check.cjs báo còn thiếu.
#
#  - Chưa có Node.js, hoặc bản trên máy quá cũ: tải Node.js LTS chính thức từ nodejs.org (có kiểm tra mã SHA-256)
#    vào thư mục "nodejs" cạnh tool. Không cần quyền quản trị, không đụng tới Node.js khác trên máy.
#  - Thiếu thư viện: chạy npm install.
#
# Mã thoát: 0 = xong, 1 = lỗi (đã in lý do).
# File này phải lưu UTF-8 có BOM, nếu không PowerShell 5.1 đọc sai chữ tiếng Việt.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$Root = Split-Path -Parent $PSScriptRoot
$LocalDir = Join-Path $Root 'nodejs'
$LocalNode = Join-Path $LocalDir 'node.exe'
$Check = Join-Path $PSScriptRoot 'check.cjs'
$Dist = 'https://nodejs.org/dist'

function Say([string]$msg, [string]$color = 'Cyan') { Write-Host $msg -ForegroundColor $color }

function Fail([string]$msg) {
    Write-Host ''
    Write-Host $msg -ForegroundColor Red
    exit 1
}

# Chạy check.cjs bằng node.exe cho trước. Trả @{ Code; Text }:
# Code 0 = đủ, 10 = Node quá cũ, 11 = thiếu thư viện, -1 = không chạy được node.exe này.
function Test-Node([string]$exe) {
    if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { return @{ Code = -1; Text = '' } }
    $ErrorActionPreference = 'Continue' # PowerShell 5.1 coi dòng stderr của chương trình ngoài là lỗi
    try {
        $text = (& $exe $Check 2>&1 | Out-String).Trim()
        return @{ Code = $LASTEXITCODE; Text = $text }
    } catch {
        return @{ Code = -1; Text = $_.Exception.Message }
    }
}
function Test-Usable($result) { $result.Code -eq 0 -or $result.Code -eq 11 }

function Get-MinVersion {
    $pkg = Get-Content -LiteralPath (Join-Path $Root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $min = ("$($pkg.engines.node)" -replace '[^\d.]', '').Trim('.')
    if (-not $min) { $min = '0' }
    while (($min.Split('.')).Count -lt 3) { $min += '.0' }
    return [version]$min
}

function Get-File([string]$url, [string]$dest, [switch]$Quiet) {
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($curl) {
        $show = if ($Quiet) { '-sS' } else { '--progress-bar' }
        & $curl.Source -L --fail --retry 2 --connect-timeout 20 $show -o $dest $url
        if ($LASTEXITCODE -eq 0) { return }
        Say '  curl không tải được, thử cách khác...' 'Yellow'
    }
    # WebClient dùng proxy cài trong Windows, curl.exe thì không.
    $wc = New-Object Net.WebClient
    $wc.Headers['User-Agent'] = 'zalo-autovote-setup'
    $wc.DownloadFile($url, $dest)
}

function Install-Node {
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $platform = switch ($arch) { 'ARM64' { 'win-arm64' } 'x86' { 'win-x86' } default { 'win-x64' } }
    $min = Get-MinVersion

    $tmp = Join-Path $Root 'nodejs.tmp' # cùng ổ đĩa với thư mục tool để chuyển thư mục được
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        Say 'Đang tìm bản Node.js LTS mới nhất...'
        $indexFile = Join-Path $tmp 'index.json'
        Get-File "$Dist/index.json" $indexFile -Quiet
        $releases = Get-Content -LiteralPath $indexFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $release = $releases |
            Where-Object { $_.lts -is [string] -and $_.files -contains "$platform-zip" -and [version]$_.version.TrimStart('v') -ge $min } |
            Sort-Object { [version]$_.version.TrimStart('v') } -Descending |
            Select-Object -First 1
        if (-not $release) { throw "nodejs.org không có bản Node.js LTS >= $min cho $platform" }

        $ver = $release.version
        $name = "node-$ver-$platform"
        $zip = Join-Path $tmp "$name.zip"

        Say "Đang tải Node.js $ver (khoảng 40 MB)..."
        Get-File "$Dist/$ver/$name.zip" $zip

        Say 'Đang kiểm tra file tải về...'
        $sumsFile = Join-Path $tmp 'SHASUMS256.txt'
        Get-File "$Dist/$ver/SHASUMS256.txt" $sumsFile -Quiet
        $expected = $null
        foreach ($line in (Get-Content -LiteralPath $sumsFile)) {
            if ($line -match "^\s*([0-9a-fA-F]{64})\s+$([regex]::Escape("$name.zip"))\s*$") { $expected = $Matches[1]; break }
        }
        $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
        if (-not $expected -or $actual -ne $expected) { throw 'File Node.js tải về bị lỗi (sai mã SHA-256). Chạy lại để tải lại.' }

        Say 'Đang giải nén...'
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
        if (Test-Path -LiteralPath $LocalDir) { Remove-Item -LiteralPath $LocalDir -Recurse -Force }
        Move-Item -LiteralPath (Join-Path $tmp $name) -Destination $LocalDir
        Say "Đã cài Node.js $ver vào thư mục nodejs của tool." 'Green'
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Find-SystemNode {
    Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue |
        Where-Object { (Split-Path -Parent $_.Source) -ne $LocalDir } |
        Select-Object -First 1 -ExpandProperty Source
}

Write-Host ''
Say '=== Đang chuẩn bị để chạy tool (cần mạng, thường chỉ lần đầu) ===' 'White'

try {
    # 1. Chọn Node.js: bản trong thư mục tool nếu có, không thì bản đã cài trên máy, không nữa thì tải về.
    if (Test-Path -LiteralPath $LocalNode) {
        $result = Test-Node $LocalNode
        if (-not (Test-Usable $result)) {
            Say "Node.js trong thư mục tool không dùng được ($($result.Text)). Tải lại..." 'Yellow'
            Install-Node
        }
        $nodeDir = $LocalDir
    } else {
        $sysNode = Find-SystemNode
        $result = Test-Node $sysNode
        if (Test-Usable $result) {
            $nodeDir = Split-Path -Parent $sysNode
        } else {
            if ($sysNode) { Say "Node.js trên máy không dùng được: $($result.Text)" 'Yellow' }
            else { Say 'Máy chưa có Node.js.' 'Yellow' }
            Install-Node
            $nodeDir = $LocalDir
        }
    }

    # 2. Thư viện.
    $env:PATH = "$nodeDir;$env:PATH"
    $node = Join-Path $nodeDir 'node.exe'
    $result = Test-Node $node
    if ($result.Code -eq 11) {
        $npm = Join-Path $nodeDir 'npm.cmd'
        if (-not (Test-Path -LiteralPath $npm)) {
            $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
        }
        if (-not $npm -and $nodeDir -ne $LocalDir) {
            Say 'Node.js trên máy không có npm. Tải bản Node.js riêng cho tool...' 'Yellow'
            Install-Node
            $nodeDir = $LocalDir
            $env:PATH = "$nodeDir;$env:PATH"
            $node = Join-Path $nodeDir 'node.exe'
            $npm = Join-Path $nodeDir 'npm.cmd'
        }
        if (-not $npm) { throw 'Không tìm thấy npm.' }

        Say 'Đang cài thư viện (npm install)...'
        Push-Location -LiteralPath $Root
        try { & $npm install --no-fund --no-audit --no-update-notifier } finally { Pop-Location }
        if ($LASTEXITCODE -ne 0) {
            Fail 'Cài thư viện bị lỗi (xem dòng báo lỗi ở trên). Kiểm tra mạng rồi chạy lại.'
        }
        $result = Test-Node $node
    }

    if ($result.Code -ne 0) { Fail "Vẫn chưa chạy được: $($result.Text)" }
    Say 'Chuẩn bị xong.' 'Green'
    Write-Host ''
    exit 0
} catch {
    Fail ("Lỗi: $($_.Exception.Message)`n`n" +
        "Kiểm tra mạng rồi chạy lại. Nếu vẫn lỗi: tự cài Node.js bản LTS từ https://nodejs.org (bấm Next tới hết), rồi chạy lại.")
}

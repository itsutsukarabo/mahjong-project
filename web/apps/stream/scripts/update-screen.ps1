<#
  5180 の写し（配信の画面を流す作業の木。既定は今のフォルダ）を main に合わせて、要る作り直しだけをする（オーナー 2026-12-31、STREAM_UI §1.1）。
  使い方（オーナーが、写しのフォルダで、今の serve を自分の窓で Ctrl+C で止めてから。手で git pull はしない：台本が取り込む）：
    powershell -ExecutionPolicy Bypass -File web\apps\stream\scripts\update-screen.ps1          # 作り直して、serve の起動のコマンドを出す
    powershell -ExecutionPolicy Bypass -File web\apps\stream\scripts\update-screen.ps1 -Start   # 作り直して、この窓で serve を起動する
  することの順：
    1. git status に手で変えたファイル（追跡していないファイルも）があれば、何もせずに止まる（終了コード 2）
    2. git fetch → git pull --ff-only origin main（早送りできなければ止まる、終了コード 3）
    3. 要る作り直しだけを選ぶ。比べる元は「前に作り直しが全部通った時の commit」（印のファイル node_modules\.mj-update-screen-built。
       node_modules は .gitignore に入っているので 1 の確かめに出ない）。pull の前の位置ではない（手で pull した後・前の作り直しが途中で
       落ちた後でも、要るものを選ぶため。2026-12-31 06:57 の件）：
       - 印の commit から今の HEAD までに変わったファイルで：pnpm-lock.yaml → corepack pnpm install、crates/ → corepack pnpm build:wasm、
         何か変わっていれば @mj/replay と @mj/stream の build
       - 印がない（初めて・読めない・その commit がない）時は全部（install・build:wasm・replay・stream）
       - それとは別に、起動のときの確かめと同じ決まり（server/wasm-stale.ts → server/wasm-check.ts の needsWasmBuild）で WASM が今のソースから
         作られていなければ build:wasm・replay・stream を、配信画面の WASM が作った WASM と違えば replay・stream を必ず足す
       どれかが落ちたら止まる（終了コード 4。印は書かない）
    台本の中で PowerShell のエラーが起きたら、そこで止まる（STOP: error、終了コード 7）
    4. 作り直しの後、serve を起動する前に、同じ決まりでもう一度確かめる。まだ WASM が古ければ止まる（終了コード 6）。通れば印に今の HEAD を書く
    5. serve の起動の引数を設定のファイル（-ArgsFile、既定 C:\Users\tetsu\mahjong-stream-config\serve-args.txt）から読み、起動のコマンドを出す
       （-Start なら起動する）。ファイルがなければ止まる（終了コード 5）。見本は台本の横の serve-args.example.txt
  この台本は、自分が起動していないプロセスを止めない（今の serve はオーナーが止める）。
  -DryRun はテスト用：作り直しのコマンドを回さず、選んだものを PLAN の行に出す（通ったものとして印も書く。-DryRunFail <段> でその段が
  落ちた形にする）。tests/update-screen.test.ts
#>
param(
  [string]$Repo = (Get-Location).Path,
  [string]$ArgsFile = "C:\Users\tetsu\mahjong-stream-config\serve-args.txt",
  [switch]$Start,
  [switch]$DryRun,
  [string]$DryRunFail = ""
)
$ErrorActionPreference = "Continue"
# 台本の中で PowerShell のエラー（引数の取り違えなど）が起きたら、黙って先へ進まずに止まる（終了コード 7）。git・node の stderr は 2>&1 で
# 出力に入れるので、ここには来ない
trap { Write-Output "[update-screen $(Get-Date -Format HH:mm:ss)] 台本の中でエラーが起きたので止まります：$_"; Write-Output "STOP: error"; exit 7 }
# テスト用：-DryRunFail error で、台本の中のエラーを起こす（上の止まり方の確かめ）
if ($DryRun -and $DryRunFail -eq "error") { Write-Error "test error (-DryRunFail error)" -ErrorAction Stop }
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say([string]$text) { Write-Output "[update-screen $(Get-Date -Format HH:mm:ss)] $text" }
# git の引数は、そのまま git に渡す。param() を書かない関数にする（param の [Parameter()] があると高度な関数になり、共通の引数 -ErrorAction・
# -ErrorVariable などを持つので、cat-file の -e がその略と取り違えられて git が回らなかった。2026-12-31 22:25 オーナーが見つけた件）
function Git-Out { $out = & git -C $Repo @args 2>&1; return ,@($out | ForEach-Object { "$_" }) }

# 1. 手で変えたファイル
$dirty = Git-Out status --porcelain
if ($LASTEXITCODE -ne 0) { Say "git status が失敗しました：$($dirty -join ' ')"; exit 1 }
$dirty = @($dirty | Where-Object { $_ -ne "" })
if ($dirty.Count -gt 0) {
  Say "手で変えたファイルがあるので、何もせずに止まります（$($dirty.Count) 個）："
  $dirty | Select-Object -First 20 | ForEach-Object { Write-Output "  $_" }
  Write-Output "STOP: dirty"
  exit 2
}

# 2. 取り込み（早送りだけ）
$before = (Git-Out rev-parse HEAD)[0]
$null = Git-Out fetch origin
if ($LASTEXITCODE -ne 0) { Say "git fetch が失敗しました"; Write-Output "STOP: fetch"; exit 3 }
$pull = Git-Out pull --ff-only origin main
if ($LASTEXITCODE -ne 0) {
  Say "早送りできないので止まります（写しに main にない commit があるなど）："
  $pull | Select-Object -First 10 | ForEach-Object { Write-Output "  $_" }
  Write-Output "STOP: ff"
  exit 3
}
$after = (Git-Out rev-parse HEAD)[0]
Say "写しの位置：$($before.Substring(0, 8)) → $($after.Substring(0, 8))"

# 3. 要る作り直し：前に作り直しが全部通った時の commit（印）から今の HEAD まで
$markFile = Join-Path $Repo "node_modules\.mj-update-screen-built"
$mark = $null
if (Test-Path -LiteralPath $markFile) {
  $m = "$(Get-Content -LiteralPath $markFile -Raw -ErrorAction SilentlyContinue)".Trim()
  if ($m -match '^[0-9a-f]{40}$') { $null = Git-Out cat-file -e "$m^{commit}"; if ($LASTEXITCODE -eq 0) { $mark = $m } }
}
$want = @{}
if ($null -eq $mark) {
  Say "前に作り直しが通った印がない（初めて・読めない・その commit がない）ので、全部を作り直します"
  foreach ($k in "install", "wasm", "replay", "stream") { $want[$k] = $true }
} else {
  # 関数の結果をいったん受けてから選ぶ（Git-Out は配列を 1 つのまとまりで返すので、パイプに直に流すと 1 つの要素になる）
  $diff = Git-Out diff --name-only $mark $after
  $changed = @($diff | Where-Object { $_ -ne "" })
  Say "前に作り直しが通った位置：$($mark.Substring(0, 8))。そこから変わったファイル $($changed.Count) 個"
  if ($changed -contains "pnpm-lock.yaml") { $want["install"] = $true }
  if (@($changed | Where-Object { $_ -like "crates/*" }).Count -gt 0) { $want["wasm"] = $true }
  if ($changed.Count -gt 0) { $want["replay"] = $true; $want["stream"] = $true }
}
# 起動のときの確かめと同じ決まり（server/wasm-stale.ts）。台本の横の道具を使う（取り込んだ後の版）
$staleTool = Join-Path $PSScriptRoot "..\server\wasm-stale.ts"
function Wasm-State {
  $o = @(& node $staleTool $Repo 2>&1 | ForEach-Object { "$_" })
  $w = ($o | Where-Object { $_ -like "WASM: *" } | Select-Object -First 1); $d = ($o | Where-Object { $_ -like "DIST: *" } | Select-Object -First 1)
  if (-not $w) { Say "WASM の確かめの答えを読めませんでした：$(($o | Select-Object -First 5) -join ' / ')" }
  return @{ wasm = $(if ($w) { $w.Substring(6) } else { "unknown" }); dist = $(if ($d) { $d.Substring(6) } else { "unknown" }) }
}
$st = Wasm-State
Say "WASM の確かめ（起動のときと同じ決まり）：WASM $($st.wasm)・配信画面の WASM $($st.dist)"
if ($st.wasm -eq "stale") { $want["wasm"] = $true; $want["replay"] = $true; $want["stream"] = $true }
if ($st.dist -eq "differs") { $want["replay"] = $true; $want["stream"] = $true }
$plan = @("install", "wasm", "replay", "stream" | Where-Object { $want[$_] })
Say "作り直し：$(if ($plan.Count) { $plan -join '・' } else { 'なし' })"
Write-Output "PLAN: $($plan -join ' ')"
$cmds = @{
  install = @("pnpm", "install");
  wasm    = @("pnpm", "build:wasm");
  replay  = @("pnpm", "--filter", "@mj/replay", "build");
  stream  = @("pnpm", "--filter", "@mj/stream", "build");
}
foreach ($step in $plan) {
  $c = $cmds[$step]
  if ($DryRun) {
    Write-Output "DRY: corepack $($c -join ' ')"
    if ($DryRunFail -eq $step) { Say "$step が失敗しました（-DryRunFail）。止まります"; Write-Output "STOP: build $step"; exit 4 }
    continue
  }
  Say "corepack $($c -join ' ')"
  Push-Location $Repo
  & corepack @c
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { Say "$step が失敗しました（終了コード $code）。止まります"; Write-Output "STOP: build $step"; exit 4 }
}

# 4. 作り直しの後の確かめ（-DryRun で build:wasm を選んだ時は、作っていないので確かめない）。通れば印を書く
if (-not ($DryRun -and $want["wasm"])) {
  $st = Wasm-State
  if ($st.wasm -eq "stale") {
    Say "作り直した後も WASM が今のソースから作られていません。serve を起動せずに止まります（web\packages\engine\pkg\build-info.json を見てください）"
    Write-Output "STOP: wasm-stale"
    exit 6
  }
  if ($st.wasm -eq "unknown") { Say "注意：WASM が新しいかを確かめられませんでした（git か node が使えないなど）" }
}
$null = New-Item -ItemType Directory -Force -Path (Split-Path $markFile)
Set-Content -LiteralPath $markFile -Value $after -Encoding ASCII
Say "作り直しが通った位置を印に書きました：$($after.Substring(0, 8))"

# 5. serve の起動
if (-not (Test-Path -LiteralPath $ArgsFile)) {
  Say "serve の引数のファイルがありません：$ArgsFile（見本は web\apps\stream\scripts\serve-args.example.txt）"
  Write-Output "STOP: args"
  exit 5
}
# 「#」で始まる行は飛ばす。ほかの行の空白で区切った語を、順に引数にする（パスに空白を入れない）
$serveArgs = @(Get-Content -LiteralPath $ArgsFile -Encoding UTF8 | Where-Object { -not $_.TrimStart().StartsWith("#") } | ForEach-Object { $_ -split "\s+" } | Where-Object { $_ -ne "" })
$line = "corepack pnpm --filter @mj/stream serve -- $($serveArgs -join ' ')"
Write-Output "SERVE: $line"
if ($Start -and -not $DryRun) {
  Say "serve を起動します（止める時はこの窓で Ctrl+C）"
  Push-Location $Repo
  & corepack pnpm --filter "@mj/stream" serve -- @serveArgs
  Pop-Location
} else {
  Say "serve はまだ起動していません。起動するには、写しのフォルダで次を回してください："
  Write-Output "  $line"
}
exit 0

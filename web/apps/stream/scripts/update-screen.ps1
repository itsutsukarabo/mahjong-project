<#
  5180 の写し（配信の画面を流す作業の木。既定は今のフォルダ）を main に合わせて、要る作り直しだけをする（オーナー 2026-12-31、STREAM_UI §1.1）。
  使い方（オーナーが、写しのフォルダで、今の serve を自分の窓で Ctrl+C で止めてから）：
    powershell -ExecutionPolicy Bypass -File web\apps\stream\scripts\update-screen.ps1          # 作り直して、serve の起動のコマンドを出す
    powershell -ExecutionPolicy Bypass -File web\apps\stream\scripts\update-screen.ps1 -Start   # 作り直して、この窓で serve を起動する
  することの順：
    1. git status に手で変えたファイル（追跡していないファイルも）があれば、何もせずに止まる（終了コード 2）
    2. git fetch → git pull --ff-only origin main（早送りできなければ止まる、終了コード 3）
    3. 前の位置から変わったファイルで、要る作り直しだけ：pnpm-lock.yaml → corepack pnpm install、crates/ → corepack pnpm build:wasm、
       そのあと @mj/replay と @mj/stream の build（どれかが落ちたら止まる、終了コード 4）。何も変わっていなければ作り直さない
    4. serve の起動の引数を設定のファイル（-ArgsFile、既定 C:\Users\tetsu\mahjong-stream-config\serve-args.txt）から読み、起動のコマンドを出す
       （-Start なら起動する）。ファイルがなければ止まる（終了コード 5）。見本は台本の横の serve-args.example.txt
  この台本は、自分が起動していないプロセスを止めない（今の serve はオーナーが止める）。
  -DryRun はテスト用：作り直しのコマンドを回さず、選んだものを PLAN の行に出すだけ（tests/update-screen.test.ts）
#>
param(
  [string]$Repo = (Get-Location).Path,
  [string]$ArgsFile = "C:\Users\tetsu\mahjong-stream-config\serve-args.txt",
  [switch]$Start,
  [switch]$DryRun
)
$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Say([string]$text) { Write-Output "[update-screen $(Get-Date -Format HH:mm:ss)] $text" }
function Git-Out { param([Parameter(ValueFromRemainingArguments = $true)][string[]]$GitArgs) $out = & git -C $Repo @GitArgs 2>&1; return ,@($out | ForEach-Object { "$_" }) }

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

# 3. 要る作り直し
$changed = @()
if ($before -ne $after) {
  # 関数の結果をいったん受けてから選ぶ（Git-Out は配列を 1 つのまとまりで返すので、パイプに直に流すと 1 つの要素になる）
  $diff = Git-Out diff --name-only $before $after
  $changed = @($diff | Where-Object { $_ -ne "" })
}
$plan = @()
if ($changed -contains "pnpm-lock.yaml") { $plan += "install" }
if (@($changed | Where-Object { $_ -like "crates/*" }).Count -gt 0) { $plan += "wasm" }
if ($changed.Count -gt 0) { $plan += "replay"; $plan += "stream" }
Say "変わったファイル $($changed.Count) 個。作り直し：$(if ($plan.Count) { $plan -join '・' } else { 'なし' })"
Write-Output "PLAN: $($plan -join ' ')"
$cmds = @{
  install = @("pnpm", "install");
  wasm    = @("pnpm", "build:wasm");
  replay  = @("pnpm", "--filter", "@mj/replay", "build");
  stream  = @("pnpm", "--filter", "@mj/stream", "build");
}
foreach ($step in $plan) {
  $c = $cmds[$step]
  if ($DryRun) { Write-Output "DRY: corepack $($c -join ' ')"; continue }
  Say "corepack $($c -join ' ')"
  Push-Location $Repo
  & corepack @c
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { Say "$step が失敗しました（終了コード $code）。止まります"; Write-Output "STOP: build $step"; exit 4 }
}

# 4. serve の起動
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

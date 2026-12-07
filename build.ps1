$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$runtime = (Get-Command node.exe).Source
if ((& $runtime -p "process.version+'/'+process.arch") -ne 'v24.16.0/x64') {
  throw 'Packaging requires Node.js 24.16.0 x64 to match windows/Node-LICENSE.rtf.'
}
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$dist = [IO.Directory]::CreateDirectory((Join-Path $PSScriptRoot 'dist')).FullName
$tmp = [IO.Directory]::CreateDirectory((Join-Path $dist ([guid]::NewGuid().ToString('N')))).FullName
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
try {
  $launcher = Join-Path $tmp 'AGYTrainer.exe'
  & $csc /nologo /target:winexe /codepage:65001 "/out:$launcher" (Join-Path $PSScriptRoot 'windows/Launcher.cs')
  if ($LASTEXITCODE) { throw 'Launcher compilation failed.' }
  $payload = Join-Path $tmp 'payload.zip'
  $zip = [IO.Compression.ZipFile]::Open($payload,'Create')
  try {
    $files = [ordered]@{'node.exe'=$runtime; 'Node-LICENSE.rtf'='windows/Node-LICENSE.rtf'; 'AGYTrainer.exe'=$launcher}
    foreach ($name in @('server.js','public/index.html','bridge/AGY_TrainerBridge.js')) { $files[$name]=$name }
    if (Test-Path -LiteralPath 'LICENSE') { $files['LICENSE']='LICENSE' }
    foreach ($name in $files.Keys) {
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Resolve-Path $files[$name]).Path,$name)
    }
  } finally { $zip.Dispose() }
  $exe = Join-Path $dist 'AGY-RPG-Trainer-Community-1.2.0.exe'
  & $csc /nologo /target:winexe /platform:x64 /codepage:65001 /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll "/resource:$payload,payload" "/out:$exe" (Join-Path $PSScriptRoot 'windows/Standalone.cs')
  if ($LASTEXITCODE) { throw 'Packaging failed.' }
  Write-Output $exe
} finally {
  foreach ($name in @('payload.zip','AGYTrainer.exe')) {
    $file=Join-Path $tmp $name
    if (Test-Path -LiteralPath $file) {Remove-Item -LiteralPath $file}
  }
  [IO.Directory]::Delete($tmp)
}



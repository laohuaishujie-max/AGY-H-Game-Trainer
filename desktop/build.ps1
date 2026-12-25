$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
if ((node -p "process.version+'/'+process.arch") -ne 'v24.16.0/x64') {throw 'Requires Node.js 24.16.0 x64'}
$out=[IO.Directory]::CreateDirectory((Join-Path $PSScriptRoot '../dist')).FullName
$base=[IO.Directory]::CreateDirectory((Join-Path $out 'box-build')).FullName
$lib=(Resolve-Path 'webview/lib/net462').Path
Copy-Item public,bridge $base -Recurse -Force
Copy-Item Box.cs,Setup.cs,NumberWindow.cs,server.js,saves.js,nds.js,playerprefs.js,renpy.js,unreal.js,rmvx.js,electron-save.js,snapshots.js,emu.js,unitymeta.js $base -Force
$csc="$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe"
$ico="$PSScriptRoot\AGY-Box.ico"
Copy-Item "$lib\Microsoft.Web.WebView2.Core.dll","$lib\Microsoft.Web.WebView2.WinForms.dll","webview/runtimes/win-x64/native/WebView2Loader.dll","../LICENSE","../windows/Node-LICENSE.rtf","../使用教程.txt",(Get-Command node.exe).Source $base -Force
Copy-Item webview/LICENSE.txt "$base\WebView2-LICENSE.txt" -Force
Copy-Item webview/NOTICE.txt "$base\WebView2-NOTICE.txt" -Force
& $csc /nologo /target:winexe /platform:x64 /codepage:65001 "/win32icon:$ico" "/out:$base\AGYBox.exe" "/r:$lib\Microsoft.Web.WebView2.Core.dll" "/r:$lib\Microsoft.Web.WebView2.WinForms.dll" "$base\Box.cs"
if($LASTEXITCODE){throw 'compile'}
& $csc /nologo /target:winexe /platform:x64 /codepage:65001 "/win32icon:$ico" "/out:$base\AGYNumbers.exe" /r:System.Web.Extensions.dll "$base\NumberWindow.cs"
if($LASTEXITCODE){throw 'compile number window'}
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$payload=Join-Path $base 'app.zip'
$stream=[IO.File]::Open($payload,'Create')
$zip=[IO.Compression.ZipArchive]::new($stream,'Create')
try{
foreach($name in @('AGYBox.exe','AGYNumbers.exe','node.exe','LICENSE','Node-LICENSE.rtf','WebView2-LICENSE.txt','WebView2-NOTICE.txt','使用教程.txt','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','public/index.html','public/logo.png','public/avatar.png','public/banner.png','public/wechat.png','public/alipay.jpg','server.js','saves.js','nds.js','playerprefs.js','renpy.js','unreal.js','rmvx.js','electron-save.js','snapshots.js','emu.js','unitymeta.js','bridge/AGY_TrainerBridge.js')){
[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $base $name),$name)
}
}finally{$zip.Dispose();$stream.Dispose()}
& $csc /nologo /target:winexe /platform:x64 /codepage:65001 "/win32icon:$ico" "/out:$out\AGY-Box-3.3-Setup.exe" /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll "/resource:$payload,payload" "$base\Setup.cs"
if($LASTEXITCODE){throw 'compile setup'}

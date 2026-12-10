# Nexus Desktop speech helper: Windows' own text-to-speech (the OneCore voices, e.g. Microsoft Heera and
# Ravi, English (India)), which Chromium's speechSynthesis does not offer. Free, offline, nothing to install.
# Started once by tts.js. Reads one JSON request per line on stdin, writes one JSON reply per line:
#   {"id":1,"cmd":"voices"}                              -> {"id":1,"voices":[{"name","lang","gender"}]}
#   {"id":2,"text":"Hello","voice":"Microsoft Heera"}   -> {"id":2,"wav":"<base64 WAV>"}
#   anything that fails                                  -> {"id":n,"error":"..."}
$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[void][Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$all = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices

function Reply($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }          # the app closed: stop
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    if ($req.cmd -eq "voices") {
      Reply @{ id = $id; voices = @($all | ForEach-Object { @{ name = $_.DisplayName; lang = $_.Language; gender = "$($_.Gender)" } }) }
      continue
    }
    $v = $all | Where-Object DisplayName -eq $req.voice | Select-Object -First 1
    $synth.Voice = if ($v) { $v } else { [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::DefaultVoice }
    $stream = Await ($synth.SynthesizeTextToStreamAsync([string]$req.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
    $ms = New-Object IO.MemoryStream
    [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream).CopyTo($ms)
    Reply @{ id = $id; wav = [Convert]::ToBase64String($ms.ToArray()) }
  } catch {
    Reply @{ id = $id; error = "$($_.Exception.Message)" }
  }
}

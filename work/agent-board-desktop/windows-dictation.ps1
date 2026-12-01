$ErrorActionPreference = 'Stop'
Add-Type -Path $env:LOOKOUT_DICTATION_SOURCE
exit ([LookoutVoiceTyping]::Open([long]$env:LOOKOUT_DICTATION_HWND))

param([switch]$DownloadModel)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
function Invoke-Checked {
    param($Program)
    & $Program @args
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}
foreach ($tool in 'node','npm.cmd','uv','ffmpeg','ffprobe') {
    Get-Command $tool -ErrorAction Stop | Out-Null
}
if (!(Test-Path node_modules)) {
    Invoke-Checked npm.cmd install
}
Invoke-Checked node -e "require('remotion'); require('@remotion/renderer'); require('@remotion/bundler')"
$py = '.\.venv\Scripts\python.exe'
if (!(Test-Path $py)) {
    Invoke-Checked uv venv .venv --python 3.12
}
Invoke-Checked uv pip install --python $py --index-url https://download.pytorch.org/whl/cu128 torch==2.11.0 torchaudio==2.11.0
Invoke-Checked uv pip install --python $py -r requirements.txt
Invoke-Checked $py -c "import torch, qwen_tts; assert torch.cuda.is_available() and torch.cuda.is_bf16_supported(), 'CUDA with BF16 required'"
$model = 'Qwen3-TTS-12Hz-1.7B-CustomVoice'
if ($DownloadModel) {
    Invoke-Checked $py -c "from modelscope import snapshot_download; snapshot_download('Qwen/$model', local_dir='models/$model')"
}
if (!(Test-Path "models/$model/config.json")) {
    Write-Warning 'Missing model. Run .\setup.ps1 -DownloadModel'
}

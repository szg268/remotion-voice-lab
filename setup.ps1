param([switch]$DownloadModel, [switch]$DownloadBaseModel, [switch]$DownloadTools, [switch]$DownloadSeparator)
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
if ($DownloadTools) {
    foreach ($tool in 'curl.exe','tar.exe') {
        Get-Command $tool -ErrorAction Stop | Out-Null
    }
    $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) 'remotion-voice-lab-tools'
    New-Item -ItemType Directory -Force $tmpDir | Out-Null
    try {
        if (!(Test-Path 'tools\ncmdump\ncmdump.exe')) {
            $ncmZip = Join-Path $tmpDir 'ncmdump-cli-2.0.1-windows-x64.zip'
            Invoke-Checked curl.exe -fsSL -o $ncmZip 'https://github.com/taurusxin/ncmdump/releases/download/v2.0.1/ncmdump-cli-2.0.1-windows-x64.zip'
            New-Item -ItemType Directory -Force 'tools\ncmdump' | Out-Null
            Invoke-Checked tar.exe -xf $ncmZip -C 'tools\ncmdump'
        }
        if (!(Test-Path 'tools\nvencc\NVEncC64.exe')) {
            $nv7z = Join-Path $tmpDir 'NVEncC_9.44_x64.7z'
            Invoke-Checked curl.exe -fsSL -o $nv7z 'https://github.com/rigaya/NVEnc/releases/download/9.44/NVEncC_9.44_x64.7z'
            New-Item -ItemType Directory -Force 'tools\nvencc' | Out-Null
            Invoke-Checked tar.exe -xf $nv7z -C 'tools\nvencc'
        }
    } finally {
        Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
    }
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
$baseModel = 'Qwen3-TTS-12Hz-1.7B-Base'
if ($DownloadBaseModel) {
    Invoke-Checked $py -c "from modelscope import snapshot_download; snapshot_download('Qwen/$baseModel', local_dir='models/$baseModel')"
}
if ($DownloadSeparator) {
    New-Item -ItemType Directory -Force 'tools\audio-separator','models\audio-separator' | Out-Null
    $sepPy = '.\tools\audio-separator\.venv\Scripts\python.exe'
    $sepExe = '.\tools\audio-separator\.venv\Scripts\audio-separator.exe'
    if (!(Test-Path $sepPy)) {
        Invoke-Checked uv venv 'tools\audio-separator\.venv' --python 3.12
    }
    Invoke-Checked uv pip install --python $sepPy --index-url https://download.pytorch.org/whl/cu128 torch==2.11.0 torchaudio==2.11.0
    Invoke-Checked uv pip install --python $sepPy --extra-index-url https://download.pytorch.org/whl/cu128 audio-separator==0.49.2 onnxruntime==1.32.0
    $sepModel = 'mel_band_roformer_kim_ft_unwa.ckpt'
    if (!(Test-Path "models\audio-separator\$sepModel")) {
        Invoke-Checked $sepExe --download_model_only --model_file_dir 'models\audio-separator' -m $sepModel
    }
}
if (!(Test-Path "models/$model/config.json")) {
    Write-Warning 'Missing model. Run .\setup.ps1 -DownloadModel'
}

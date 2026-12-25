'use strict';
// Usage: node scripts/check_env.cjs [--json]
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function runCapture(cmd, args, opts = {}) {
  try {
    const r = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout: opts.timeout || 15000,
      cwd: opts.cwd || ROOT,
      windowsHide: true,
    });
    return {
      ok: !r.error && r.status === 0,
      status: r.status,
      stdout: (r.stdout || '').trim(),
      stderr: (r.stderr || '').trim(),
      error: r.error ? r.error.message : null,
    };
  } catch (e) {
    return {ok: false, status: null, stdout: '', stderr: '', error: e.message};
  }
}

function firstLine(s) {
  return (s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

function findFileRecursive(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, {withFileTypes: true});
  for (const e of entries) {
    if (e.isFile() && e.name.toLowerCase() === targetName.toLowerCase()) {
      return path.join(dir, e.name);
    }
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const found = findFileRecursive(path.join(dir, e.name), targetName);
      if (found) return found;
    }
  }
  return null;
}

function resolveInPath(names) {
  for (const name of names) {
    const r = runCapture('where.exe', [name]);
    if (r.ok && r.stdout) {
      const hit = firstLine(r.stdout);
      if (hit) return hit;
    }
  }
  return null;
}

function addItem(list, category, name, status, detail, required = false) {
  list.push({category, name, status, detail, required});
}

function findGitHubDesktopGit() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'GitHubDesktop');
  if (!base || !fs.existsSync(base)) return null;
  let dirs;
  try {
    dirs = fs.readdirSync(base, {withFileTypes: true})
      .filter((e) => e.isDirectory() && e.name.startsWith('app-'))
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, {numeric: true}));
  } catch {
    return null;
  }
  for (const d of dirs) {
    const cmdDir = path.join(base, d, 'resources', 'app', 'git', 'cmd');
    const candidate = path.join(cmdDir, 'git.exe');
    try {
      if (fs.existsSync(candidate) || fs.readdirSync(cmdDir).some((n) => n.toLowerCase() === 'git.exe')) {
        return candidate;
      }
    } catch {
      // keep checking
    }
  }
  return null;
}

function checkEnv() {
  const items = [];

  // Core runtimes
  addItem(items, 'Core', 'node', 'ok', process.version, true);

  const npmRes = runCapture('cmd.exe', ['/c', 'npm.cmd', '-v']);
  addItem(items, 'Core', 'npm', npmRes.ok ? 'ok' : 'missing', npmRes.ok ? firstLine(npmRes.stdout) : 'not found', true);

  const uvRes = runCapture('uv', ['--version']);
  addItem(items, 'Core', 'uv', uvRes.ok ? 'ok' : 'missing', uvRes.ok ? firstLine(uvRes.stdout) : 'not found', true);

  const ffRes = runCapture('ffmpeg', ['-version']);
  addItem(items, 'Core', 'ffmpeg', ffRes.ok ? 'ok' : 'missing', ffRes.ok ? firstLine(ffRes.stdout) : 'not found', true);

  const ffpRes = runCapture('ffprobe', ['-version']);
  addItem(items, 'Core', 'ffprobe', ffpRes.ok ? 'ok' : 'missing', ffpRes.ok ? firstLine(ffpRes.stdout) : 'not found', true);

  const gitRes = runCapture('git', ['--version']);
  if (gitRes.ok) {
    addItem(items, 'Core', 'git', 'ok', firstLine(gitRes.stdout), false);
  } else {
    const desktopGit = findGitHubDesktopGit();
    if (desktopGit) {
      const dGitRes = runCapture(desktopGit, ['--version']);
      const ver = dGitRes.ok ? firstLine(dGitRes.stdout) : 'version check failed';
      addItem(items, 'Core', 'git', 'warn', `GitHub Desktop bundled only (${ver}, ${desktopGit}); not in PATH`, false);
    } else {
      addItem(items, 'Core', 'git', 'missing', 'not in PATH', false);
    }
  }

  // GPU
  const gpuRes = runCapture('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader']);
  addItem(items, 'GPU', 'nvidia-smi', gpuRes.ok ? 'ok' : 'missing', gpuRes.ok ? firstLine(gpuRes.stdout) : 'not available', true);

  // Python venv
  const venvPy = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(venvPy)) {
    const pyVer = runCapture(venvPy, ['--version']);
    addItem(items, 'Python', '.venv python', pyVer.ok ? 'ok' : 'warn', pyVer.ok ? firstLine(pyVer.stdout) : pyVer.error, true);

    const torchCheck = runCapture(
      venvPy,
      ['-c', 'import json, torch, qwen_tts; print(json.dumps({"torch": torch.__version__, "cuda": torch.cuda.is_available(), "bf16": torch.cuda.is_bf16_supported()}))'],
      {timeout: 60000}
    );
    if (torchCheck.ok) {
      const jsonLine = torchCheck.stdout.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
      if (jsonLine) {
        const info = JSON.parse(jsonLine);
        const ok = info.cuda && info.bf16;
        addItem(items, 'Python', 'torch + qwen_tts', ok ? 'ok' : 'warn', `torch ${info.torch}, cuda=${info.cuda}, bf16=${info.bf16}`, true);
      } else {
        addItem(items, 'Python', 'torch + qwen_tts', 'warn', firstLine(torchCheck.stdout), true);
      }
    } else {
      addItem(items, 'Python', 'torch + qwen_tts', 'missing', firstLine(torchCheck.stderr) || torchCheck.error, true);
    }

    const mutagenCheck = runCapture(venvPy, ['-c', 'import mutagen; print(mutagen.version_string)']);
    addItem(items, 'Optional', 'mutagen (venv)', mutagenCheck.ok ? 'ok' : 'missing', mutagenCheck.ok ? firstLine(mutagenCheck.stdout) : 'not installed', false);
  } else {
    addItem(items, 'Python', '.venv python', 'missing', `not found: ${venvPy}`, true);
    addItem(items, 'Optional', 'mutagen (venv)', 'missing', '.venv missing', false);
  }

  // Models
  const customVoiceCfg = path.join(ROOT, 'models', 'Qwen3-TTS-12Hz-1.7B-CustomVoice', 'config.json');
  addItem(items, 'Models', 'Qwen3-TTS CustomVoice', fs.existsSync(customVoiceCfg) ? 'ok' : 'missing', fs.existsSync(customVoiceCfg) ? 'models/Qwen3-TTS-12Hz-1.7B-CustomVoice' : 'missing config.json', true);

  const baseCfg = path.join(ROOT, 'models', 'Qwen3-TTS-12Hz-1.7B-Base', 'config.json');
  addItem(items, 'Optional', 'Qwen3-TTS Base', fs.existsSync(baseCfg) ? 'ok' : 'missing', fs.existsSync(baseCfg) ? 'models/Qwen3-TTS-12Hz-1.7B-Base' : 'not installed (planned)', false);

  // Tools: NVEncC
  const nvenccBin =
    (fs.existsSync(path.join(ROOT, 'tools', 'nvencc', 'NVEncC64.exe')) && path.join(ROOT, 'tools', 'nvencc', 'NVEncC64.exe')) ||
    findFileRecursive(path.join(ROOT, 'tools', 'nvencc'), 'NVEncC64.exe') ||
    resolveInPath(['NVEncC64.exe']);
  if (nvenccBin) {
    const verRes = runCapture(nvenccBin, ['--version'], {cwd: path.dirname(nvenccBin)});
    const verText = firstLine(verRes.stdout || verRes.stderr);
    addItem(items, 'Tools', 'NVEncC64', 'ok', `${nvenccBin} (${verText})`, false);

    const featRes = runCapture(nvenccBin, ['--check-features'], {cwd: path.dirname(nvenccBin), timeout: 30000});
    const combined = `${featRes.stdout}\n${featRes.stderr}`;
    const hasHevc10 = /Codec:\s*H\.265\/HEVC[\s\S]*?10bit\s*depth\s+yes/i.test(combined);
    const hasAv1 = /Codec:\s*AV1[\s\S]*?10bit\s*depth\s+yes/i.test(combined);
    const hasNgx = /^\s*ngx\s*:\s*yes/im.test(combined);
    const hasNvvfx = /^\s*nvvfx\s*:\s*yes/im.test(combined);
    const nvDir = path.dirname(nvenccBin);
    const hasVsrDll = fs.existsSync(path.join(nvDir, 'nvngx_vsr.dll'));
    const hasTrueHdrDll = fs.existsSync(path.join(nvDir, 'nvngx_truehdr.dll'));
    const featSummary = featRes.ok
      ? `hevc10=${hasHevc10 ? 'yes' : 'no'}, av1-10=${hasAv1 ? 'yes' : 'no'}, ngx=${hasNgx ? 'yes' : 'no'}, nvvfx=${hasNvvfx ? 'yes' : 'no'}, vsr-dll=${hasVsrDll ? 'yes' : 'no'}, truehdr-dll=${hasTrueHdrDll ? 'yes' : 'no'}`
      : `check-features failed (${featRes.status}): ${firstLine(featRes.stderr || featRes.stdout)}`;
    addItem(items, 'Tools', 'NVEncC features', featRes.ok ? 'ok' : 'warn', featSummary, false);
  } else {
    addItem(items, 'Tools', 'NVEncC64', 'missing', 'not found in tools/nvencc or PATH', false);
  }

  // Tools: ncmdump
  const ncmdumpBin =
    (fs.existsSync(path.join(ROOT, 'tools', 'ncmdump', 'ncmdump.exe')) && path.join(ROOT, 'tools', 'ncmdump', 'ncmdump.exe')) ||
    findFileRecursive(path.join(ROOT, 'tools', 'ncmdump'), 'ncmdump.exe') ||
    resolveInPath(['ncmdump.exe', 'ncmdump']);
  addItem(items, 'Tools', 'ncmdump', ncmdumpBin ? 'ok' : 'missing', ncmdumpBin || 'not found in tools/ncmdump or PATH', false);

  // Optional vocal separation
  const uvrBin = findFileRecursive(path.join(ROOT, 'tools'), 'UVR_CLI.exe') || resolveInPath(['UVR_CLI.exe']);
  addItem(items, 'Optional', 'UVR_CLI', uvrBin ? 'ok' : 'missing', uvrBin || 'not installed (planned)', false);
  const localSepWin = path.join(ROOT, 'tools', 'audio-separator', '.venv', 'Scripts', 'audio-separator.exe');
  const localSepNix = path.join(ROOT, 'tools', 'audio-separator', '.venv', 'bin', 'audio-separator');
  const sepBin =
    (fs.existsSync(localSepWin) && localSepWin) ||
    (fs.existsSync(localSepNix) && localSepNix) ||
    resolveInPath(['audio-separator.exe', 'audio-separator']);
  addItem(items, 'Optional', 'audio-separator', sepBin ? 'ok' : 'missing', sepBin || 'not installed (planned)', false);
  const sepModelDir = path.join(ROOT, 'models', 'audio-separator');
  let sepModels = [];
  if (fs.existsSync(sepModelDir)) {
    sepModels = fs.readdirSync(sepModelDir).filter((n) => /\.(ckpt|onnx|pth|safetensors)$/i.test(n));
  }
  addItem(
    items,
    'Optional',
    'separation models',
    sepModels.length > 0 ? 'ok' : 'missing',
    sepModels.length > 0 ? `models/audio-separator (${sepModels.join(', ')})` : 'not downloaded',
    false
  );

  // Creative apps
  const psPath = 'C:\\Program Files\\Adobe\\Adobe Photoshop 2026\\Photoshop.exe';
  addItem(items, 'Apps', 'Adobe Photoshop', fs.existsSync(psPath) ? 'ok' : 'missing', fs.existsSync(psPath) ? psPath : 'not found at default 2026 path', false);
  const prPath = 'C:\\Program Files\\Adobe\\Adobe Premiere Pro 2025\\Adobe Premiere Pro.exe';
  addItem(items, 'Apps', 'Adobe Premiere Pro', fs.existsSync(prPath) ? 'ok' : 'missing', fs.existsSync(prPath) ? prPath : 'not found at default 2025 path', false);

  return {root: ROOT, checkedAt: new Date().toISOString(), items};
}

function main() {
  const jsonMode = process.argv.includes('--json');
  const report = checkEnv();

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`Environment check: ${report.root}`);
  console.log('');
  for (const it of report.items) {
    const tag = it.status === 'ok' ? '[OK]  ' : it.status === 'warn' ? '[WARN]' : '[MISS]';
    const cat = it.category.padEnd(8, ' ');
    const name = it.name.padEnd(22, ' ');
    console.log(`${tag} ${cat} ${name} ${it.detail}`);
  }
}

module.exports = {checkEnv};

if (require.main === module) {
  main();
}

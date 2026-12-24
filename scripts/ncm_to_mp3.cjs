'use strict';
// Usage:
//   node scripts/ncm_to_mp3.cjs <file-or-dir>...
//     [--out <file>]
//     [--out-dir <dir>]
//     [--recursive]
//     [--bitrate 320k]
//     [--keep-lossless]
//     [--overwrite]
//     [--ncmdump <path>]
//     [--ffmpeg <path>]
//     [--ffprobe <path>]
//     [--json]
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function printUsage() {
  console.log(
    'Usage: node scripts/ncm_to_mp3.cjs <file-or-dir>... [--out <file>] [--out-dir <dir>] [--recursive] [--bitrate 320k] [--keep-lossless] [--overwrite] [--ncmdump <path>] [--ffmpeg <path>] [--ffprobe <path>] [--json]'
  );
}

function parseArgs(argv) {
  const opts = {
    inputs: [],
    out: null,
    outDir: null,
    recursive: false,
    bitrate: '320k',
    keepLossless: false,
    overwrite: false,
    ncmdump: null,
    ffmpeg: null,
    ffprobe: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--out') {
      opts.out = argv[++i] || '';
    } else if (a === '--out-dir') {
      opts.outDir = argv[++i] || '';
    } else if (a === '--recursive' || a === '-r') {
      opts.recursive = true;
    } else if (a === '--bitrate') {
      opts.bitrate = argv[++i] || '320k';
    } else if (a === '--keep-lossless') {
      opts.keepLossless = true;
    } else if (a === '--overwrite') {
      opts.overwrite = true;
    } else if (a === '--ncmdump') {
      opts.ncmdump = argv[++i] || '';
    } else if (a === '--ffmpeg') {
      opts.ffmpeg = argv[++i] || '';
    } else if (a === '--ffprobe') {
      opts.ffprobe = argv[++i] || '';
    } else if (a === '--json') {
      opts.json = true;
    } else if (a.startsWith('--')) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      opts.inputs.push(a);
    }
  }
  return opts;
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

function resolveNcmdump(explicit) {
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`ncmdump binary not found: ${resolved}`);
    }
    return resolved;
  }
  if (process.env.NCMDUMP_BIN) {
    const resolved = path.resolve(process.env.NCMDUMP_BIN);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  }
  const direct = path.join(ROOT, 'tools', 'ncmdump', 'ncmdump.exe');
  if (fs.existsSync(direct)) return direct;
  const nested = findFileRecursive(path.join(ROOT, 'tools', 'ncmdump'), 'ncmdump.exe');
  if (nested) return nested;
  const probe = spawnSync('where.exe', ['ncmdump'], {encoding: 'utf8'});
  if (probe.status === 0 && probe.stdout) {
    const first = probe.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  }
  throw new Error('ncmdump.exe not found (checked --ncmdump, NCMDUMP_BIN, tools/ncmdump/, PATH)');
}

function resolveFfmpeg(explicit) {
  return explicit || process.env.FFMPEG_BIN || 'ffmpeg';
}

function resolveFfprobe(explicit) {
  return explicit || process.env.FFPROBE_BIN || 'ffprobe';
}

function collectNcmFiles(inputs, recursive) {
  const results = [];
  const seen = new Set();

  function walkDir(dir) {
    const entries = fs.readdirSync(dir, {withFileTypes: true});
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (recursive) walkDir(full);
      } else if (e.isFile() && path.extname(e.name).toLowerCase() === '.ncm') {
        const key = path.resolve(full).toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          results.push(path.resolve(full));
        }
      }
    }
  }

  for (const raw of inputs) {
    const p = path.resolve(raw);
    if (!fs.existsSync(p)) {
      throw new Error(`Input not found: ${p}`);
    }
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      walkDir(p);
    } else if (st.isFile()) {
      if (path.extname(p).toLowerCase() !== '.ncm') {
        throw new Error(`Not an .ncm file: ${p}`);
      }
      const key = p.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        results.push(p);
      }
    }
  }
  return results;
}

function probeAudio(file, ffprobeBin) {
  const bin = resolveFfprobe(ffprobeBin);
  const r = spawnSync(
    bin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file],
    {encoding: 'utf8', maxBuffer: 10 * 1024 * 1024}
  );
  if (r.error) throw new Error(`Failed to run ${bin}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`ffprobe failed for ${file}: ${(r.stderr || '').trim()}`);
  const data = JSON.parse(r.stdout);
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (!audio) throw new Error(`No audio stream found in ${file}`);
  const fmt = data.format || {};
  const duration = parseFloat(fmt.duration || audio.duration || '0');
  const bitRate = fmt.bit_rate ? parseInt(fmt.bit_rate, 10) : null;
  return {
    codec: audio.codec_name || '',
    sampleRate: audio.sample_rate ? parseInt(audio.sample_rate, 10) : null,
    channels: audio.channels || null,
    duration: Number.isFinite(duration) ? duration : 0,
    bitRate: Number.isFinite(bitRate) ? bitRate : null,
    tags: fmt.tags || {},
  };
}

function findDecryptedAudio(dir) {
  const entries = fs.readdirSync(dir, {withFileTypes: true});
  const candidates = [];
  for (const e of entries) {
    if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (ext === '.mp3' || ext === '.flac') {
        candidates.push(path.join(dir, e.name));
      }
    }
  }
  return candidates[0] || null;
}

function removeIfExists(file) {
  try {
    if (file && fs.existsSync(file)) fs.rmSync(file, {force: true});
  } catch {
    // ignore cleanup error
  }
}

function convertOne(ncmFile, ncmdumpBin, opts = {}) {
  const bitrate = opts.bitrate || '320k';
  const ffmpegBin = resolveFfmpeg(opts.ffmpeg);
  const ffprobeBin = resolveFfprobe(opts.ffprobe);
  const baseName = path.basename(ncmFile, path.extname(ncmFile));
  const explicitOut = opts.out ? path.resolve(opts.out) : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncm2mp3-'));
  try {
    // Never pass -m so source .ncm files are always preserved.
    const dumpRes = spawnSync(ncmdumpBin, ['-o', tmpDir, ncmFile], {
      cwd: path.dirname(ncmdumpBin),
      encoding: 'utf8',
    });
    if (dumpRes.error) {
      throw new Error(`Failed to run ncmdump: ${dumpRes.error.message}`);
    }
    if (dumpRes.status !== 0) {
      const detail = (dumpRes.stderr || dumpRes.stdout || '').trim();
      throw new Error(`ncmdump exited with code ${dumpRes.status}${detail ? `: ${detail}` : ''}`);
    }

    const decrypted = findDecryptedAudio(tmpDir);
    if (!decrypted) {
      throw new Error('ncmdump succeeded but produced no .mp3 or .flac file');
    }

    const decExt = path.extname(decrypted).toLowerCase();
    let targetPath;
    let outExt;
    let needsTranscode;

    if (explicitOut) {
      targetPath = explicitOut;
      const reqExt = path.extname(explicitOut).toLowerCase();
      if (decExt === '.flac' && reqExt === '.mp3') {
        needsTranscode = true;
        outExt = '.mp3';
      } else if (decExt === '.flac' && reqExt === '.flac') {
        needsTranscode = false;
        outExt = '.flac';
      } else {
        needsTranscode = decExt === '.flac' && !opts.keepLossless;
        outExt = reqExt || (needsTranscode ? '.mp3' : decExt);
      }
    } else {
      needsTranscode = decExt === '.flac' && !opts.keepLossless;
      outExt = needsTranscode ? '.mp3' : decExt;
      const targetDir = opts.outDir ? path.resolve(opts.outDir) : path.dirname(ncmFile);
      targetPath = path.join(targetDir, `${baseName}${outExt}`);
    }

    fs.mkdirSync(path.dirname(targetPath), {recursive: true});

    if (fs.existsSync(targetPath) && !opts.overwrite) {
      return {
        input: ncmFile,
        output: targetPath,
        status: 'skipped',
        reason: 'target already exists (use --overwrite to replace)',
      };
    }

    const tmpOut = `${targetPath}.tmp${outExt}`;
    removeIfExists(tmpOut);

    try {
      if (needsTranscode) {
        const ffArgs = [
          '-y', '-loglevel', 'error',
          '-i', decrypted,
          '-map', '0:a:0',
          '-map', '0:v?',
          '-c:a', 'libmp3lame',
          '-b:a', bitrate,
          '-c:v', 'copy',
          '-id3v2_version', '3',
          '-map_metadata', '0',
          tmpOut,
        ];
        const ffRes = spawnSync(ffmpegBin, ffArgs, {encoding: 'utf8'});
        if (ffRes.error) throw new Error(`Failed to run ${ffmpegBin}: ${ffRes.error.message}`);
        if (ffRes.status !== 0) {
          throw new Error(`ffmpeg exited with code ${ffRes.status}: ${(ffRes.stderr || '').trim()}`);
        }
      } else {
        fs.copyFileSync(decrypted, tmpOut);
      }

      const info = probeAudio(tmpOut, ffprobeBin);
      removeIfExists(targetPath);
      fs.renameSync(tmpOut, targetPath);

      return {
        input: ncmFile,
        output: targetPath,
        status: 'ok',
        sourceFormat: decExt.slice(1),
        transcoded: needsTranscode,
        bytes: fs.statSync(targetPath).size,
        info,
      };
    } catch (err) {
      removeIfExists(tmpOut);
      throw err;
    }
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

function convertNcm(rawOpts = {}) {
  const opts = {
    inputs: [],
    out: null,
    outDir: null,
    recursive: false,
    bitrate: '320k',
    keepLossless: false,
    overwrite: false,
    ncmdump: null,
    ffmpeg: null,
    ffprobe: null,
    json: false,
    ...rawOpts,
  };
  if (!Array.isArray(opts.inputs) || opts.inputs.length === 0) {
    throw new Error('At least one .ncm file or directory is required');
  }
  const ncmdumpBin = resolveNcmdump(opts.ncmdump);
  const files = collectNcmFiles(opts.inputs, opts.recursive);

  if (opts.out && files.length !== 1) {
    throw new Error(`--out requires exactly 1 .ncm input file, found ${files.length} (use --out-dir for multiple files)`);
  }

  const log = (...args) => {
    if (opts.json) console.error(...args);
    else console.log(...args);
  };

  let okCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const results = [];

  for (const file of files) {
    try {
      const res = convertOne(file, ncmdumpBin, opts);
      results.push(res);
      if (res.status === 'skipped') {
        skippedCount++;
        log(`[SKIP] ${path.basename(file)} -> ${res.reason}`);
      } else {
        okCount++;
        const kb = res.info.bitRate ? `${Math.round(res.info.bitRate / 1000)}kbps` : 'n/a';
        const mode = res.transcoded ? `flac->mp3 (${opts.bitrate})` : res.sourceFormat;
        log(
          `[OK]   ${path.basename(file)} -> ${res.output} [${mode}, ${res.info.duration.toFixed(2)}s, ${res.info.sampleRate}Hz, ${res.info.channels}ch, ${kb}]`
        );
      }
    } catch (err) {
      failedCount++;
      const message = err && err.message ? err.message : String(err);
      results.push({input: file, status: 'failed', error: message});
      console.error(`[FAIL] ${path.basename(file)}: ${message}`);
    }
  }

  return {
    ok: failedCount === 0,
    total: files.length,
    okCount,
    skippedCount,
    failedCount,
    results,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.inputs.length === 0) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const summary = convertNcm(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(summary) + '\n');
  } else {
    console.log(`Summary: total=${summary.total}, ok=${summary.okCount}, skipped=${summary.skippedCount}, failed=${summary.failedCount}`);
  }
  if (!summary.ok) process.exit(1);
}

module.exports = {convertNcm, convertOne, collectNcmFiles, resolveNcmdump, parseArgs};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

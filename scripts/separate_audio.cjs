'use strict';
// Standalone 2-stem vocal/instrumental separation CLI & Node module.
// Wraps audio-separator (tools/audio-separator/.venv) + FFmpeg.
// Usage:
//   node scripts/separate_audio.cjs <file-or-dir>...
//     [--out-dir <dir>]
//     [--stems instrumental|vocals|both]
//     [--format mp3|wav|flac]
//     [--bitrate 320k]
//     [--model <filename>]
//     [--model-dir <dir>]
//     [--separator <path>]
//     [--ffmpeg <path>]
//     [--ffprobe <path>]
//     [--recursive]
//     [--overwrite]
//     [--json]
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');
const {
  ROOT,
  resolveBinary,
  resolveFfmpeg,
  resolveFfprobe,
  probeMedia,
  removeIfExists,
  makeLogger,
} = require('./lib/cli.cjs');

const DEFAULT_MODEL = 'mel_band_roformer_kim_ft_unwa.ckpt';
const DEFAULT_MODEL_DIR = path.join(ROOT, 'models', 'audio-separator');
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus']);
const VALID_STEMS = new Set(['instrumental', 'vocals', 'both']);
const VALID_FORMATS = new Set(['mp3', 'wav', 'flac']);

function printUsage() {
  console.log(
    'Usage: node scripts/separate_audio.cjs <file-or-dir>... [--out-dir <dir>] [--stems instrumental|vocals|both] [--format mp3|wav|flac] [--bitrate 320k] [--model <filename>] [--model-dir <dir>] [--separator <path>] [--ffmpeg <path>] [--ffprobe <path>] [--recursive] [--overwrite] [--json]'
  );
}

function parseArgs(argv) {
  const opts = {
    inputs: [],
    outDir: null,
    stems: 'both',
    format: 'mp3',
    bitrate: '320k',
    model: DEFAULT_MODEL,
    modelDir: DEFAULT_MODEL_DIR,
    separator: null,
    ffmpeg: null,
    ffprobe: null,
    recursive: false,
    overwrite: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--out-dir') opts.outDir = argv[++i] || '';
    else if (a === '--stems') opts.stems = (argv[++i] || '').toLowerCase();
    else if (a === '--format') opts.format = (argv[++i] || '').toLowerCase();
    else if (a === '--bitrate') opts.bitrate = argv[++i] || '320k';
    else if (a === '--model') opts.model = argv[++i] || DEFAULT_MODEL;
    else if (a === '--model-dir') opts.modelDir = argv[++i] || DEFAULT_MODEL_DIR;
    else if (a === '--separator') opts.separator = argv[++i] || '';
    else if (a === '--ffmpeg') opts.ffmpeg = argv[++i] || '';
    else if (a === '--ffprobe') opts.ffprobe = argv[++i] || '';
    else if (a === '--recursive' || a === '-r') opts.recursive = true;
    else if (a === '--overwrite') opts.overwrite = true;
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else opts.inputs.push(a);
  }
  if (!VALID_STEMS.has(opts.stems)) {
    throw new Error(`Invalid --stems: ${opts.stems} (expected instrumental, vocals, or both)`);
  }
  if (!VALID_FORMATS.has(opts.format)) {
    throw new Error(`Invalid --format: ${opts.format} (expected mp3, wav, or flac)`);
  }
  return opts;
}

function resolveSeparator(explicit) {
  const bin = resolveBinary(
    explicit,
    'AUDIO_SEPARATOR_BIN',
    [
      path.join(ROOT, 'tools', 'audio-separator', '.venv', 'Scripts', 'audio-separator.exe'),
      path.join(ROOT, 'tools', 'audio-separator', '.venv', 'bin', 'audio-separator'),
    ],
    ['audio-separator.exe', 'audio-separator']
  );
  if (!bin) {
    throw new Error(
      'audio-separator not found (checked --separator, AUDIO_SEPARATOR_BIN, tools/audio-separator/.venv/, PATH)'
    );
  }
  return bin;
}

function collectAudioFiles(inputs, recursive) {
  const results = [];
  const seen = new Set();

  function walkDir(dir) {
    const entries = fs.readdirSync(dir, {withFileTypes: true});
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (recursive) walkDir(full);
      } else if (e.isFile() && AUDIO_EXTS.has(path.extname(e.name).toLowerCase())) {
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
      const ext = path.extname(p).toLowerCase();
      if (!AUDIO_EXTS.has(ext)) {
        throw new Error(`Unsupported audio file extension: ${p}`);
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

function matchStemFile(wavFiles, kind, singleExpected) {
  const patterns =
    kind === 'instrumental'
      ? [/\(instrumental\)/i, /\(no[_\s-]*vocals\)/i, /\(other\)/i]
      : [/\(vocals\)/i];
  for (const re of patterns) {
    const hit = wavFiles.find((f) => re.test(path.basename(f)));
    if (hit) return hit;
  }
  if (singleExpected && wavFiles.length === 1) {
    return wavFiles[0];
  }
  return null;
}

function finalizeStem(stemWav, inputFile, targetPath, opts) {
  const ffmpegBin = resolveFfmpeg(opts.ffmpeg);
  const ffprobeBin = resolveFfprobe(opts.ffprobe);
  const ext = `.${opts.format}`;
  const tmpOut = `${targetPath}.tmp${ext}`;
  fs.mkdirSync(path.dirname(targetPath), {recursive: true});
  removeIfExists(tmpOut);

  try {
    if (opts.format === 'mp3') {
      const bitrate = opts.bitrate || '320k';
      // Try preserving tags and embedded cover from source audio first.
      const withMeta = [
        '-y', '-loglevel', 'error',
        '-i', stemWav,
        '-i', inputFile,
        '-map', '0:a:0',
        '-map', '1:v?',
        '-c:a', 'libmp3lame',
        '-b:a', bitrate,
        '-c:v', 'copy',
        '-map_metadata', '1',
        '-id3v2_version', '3',
        tmpOut,
      ];
      let ffRes = spawnSync(ffmpegBin, withMeta, {encoding: 'utf8', windowsHide: true});
      if (ffRes.error) throw new Error(`Failed to run ${ffmpegBin}: ${ffRes.error.message}`);
      if (ffRes.status !== 0) {
        removeIfExists(tmpOut);
        const plain = [
          '-y', '-loglevel', 'error',
          '-i', stemWav,
          '-c:a', 'libmp3lame',
          '-b:a', bitrate,
          tmpOut,
        ];
        ffRes = spawnSync(ffmpegBin, plain, {encoding: 'utf8', windowsHide: true});
        if (ffRes.error) throw new Error(`Failed to run ${ffmpegBin}: ${ffRes.error.message}`);
        if (ffRes.status !== 0) {
          throw new Error(`ffmpeg exited with code ${ffRes.status}: ${(ffRes.stderr || '').trim()}`);
        }
      }
    } else if (opts.format === 'flac') {
      const ffRes = spawnSync(
        ffmpegBin,
        ['-y', '-loglevel', 'error', '-i', stemWav, '-c:a', 'flac', tmpOut],
        {encoding: 'utf8', windowsHide: true}
      );
      if (ffRes.error) throw new Error(`Failed to run ${ffmpegBin}: ${ffRes.error.message}`);
      if (ffRes.status !== 0) {
        throw new Error(`ffmpeg exited with code ${ffRes.status}: ${(ffRes.stderr || '').trim()}`);
      }
    } else {
      fs.copyFileSync(stemWav, tmpOut);
    }

    const info = probeMedia(tmpOut, ffprobeBin);
    if (!info.audios || info.audios.length === 0) {
      throw new Error(`Output validation failed (no audio stream): ${targetPath}`);
    }
    removeIfExists(targetPath);
    fs.renameSync(tmpOut, targetPath);

    return {
      output: targetPath,
      bytes: info.size,
      duration: info.duration,
      bitRate: info.bitRate,
      audio: info.audios[0],
    };
  } catch (err) {
    removeIfExists(tmpOut);
    throw err;
  }
}

function separateOne(inputFile, sepBin, opts = {}) {
  const stemsMode = opts.stems || 'both';
  const format = opts.format || 'mp3';
  const model = opts.model || DEFAULT_MODEL;
  const modelDir = path.resolve(opts.modelDir || DEFAULT_MODEL_DIR);
  const outDir = opts.outDir ? path.resolve(opts.outDir) : path.dirname(inputFile);
  const baseName = path.basename(inputFile, path.extname(inputFile));

  const wanted = stemsMode === 'both' ? ['instrumental', 'vocals'] : [stemsMode];
  const targets = {};
  for (const kind of wanted) {
    targets[kind] = path.join(outDir, `${baseName}(${kind}).${format}`);
  }

  if (!opts.overwrite && wanted.every((k) => fs.existsSync(targets[k]))) {
    return {
      input: inputFile,
      status: 'skipped',
      reason: 'target(s) already exist (use --overwrite to replace)',
      outputs: targets,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvl-sep-'));
  try {
    const args = [
      inputFile,
      '--model_filename', model,
      '--model_file_dir', modelDir,
      '--output_dir', tmpDir,
      '--output_format', 'WAV',
    ];
    // Note: some RoFormer models name the non-vocal stem "Other" instead of "Instrumental",
    // so only pass --single_stem Vocals when vocals-only is requested; otherwise let both emit
    // and select the matching instrumental/other WAV reliably.
    if (stemsMode === 'vocals') {
      args.push('--single_stem', 'Vocals');
    }

    const sepScriptsDir = path.dirname(sepBin);
    const sepRes = spawnSync(sepBin, args, {
      stdio: opts.json ? ['ignore', 2, 2] : 'inherit',
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PATH: `${sepScriptsDir}${path.delimiter}${process.env.PATH || ''}`,
      },
      windowsHide: true,
    });
    if (sepRes.error) {
      throw new Error(`Failed to run audio-separator: ${sepRes.error.message}`);
    }
    if (sepRes.status !== 0) {
      throw new Error(`audio-separator exited with code ${sepRes.status}`);
    }

    const wavFiles = fs
      .readdirSync(tmpDir, {withFileTypes: true})
      .filter((e) => e.isFile() && path.extname(e.name).toLowerCase() === '.wav')
      .map((e) => path.join(tmpDir, e.name));

    if (wavFiles.length === 0) {
      throw new Error('audio-separator finished without producing any WAV stems');
    }

    const outputs = {};
    for (const kind of wanted) {
      const stemWav = matchStemFile(wavFiles, kind, wanted.length === 1);
      if (!stemWav) {
        const names = wavFiles.map((f) => path.basename(f)).join(', ');
        throw new Error(`Could not locate '${kind}' stem in outputs: ${names}`);
      }
      outputs[kind] = finalizeStem(stemWav, inputFile, targets[kind], {
        format,
        bitrate: opts.bitrate || '320k',
        ffmpeg: opts.ffmpeg,
        ffprobe: opts.ffprobe,
      });
    }

    return {
      input: inputFile,
      status: 'ok',
      model,
      format,
      stems: wanted,
      outputs,
    };
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

function separateAudio(rawOpts = {}) {
  const opts = {
    inputs: [],
    outDir: null,
    stems: 'both',
    format: 'mp3',
    bitrate: '320k',
    model: DEFAULT_MODEL,
    modelDir: DEFAULT_MODEL_DIR,
    separator: null,
    ffmpeg: null,
    ffprobe: null,
    recursive: false,
    overwrite: false,
    json: false,
    ...rawOpts,
  };
  if (!Array.isArray(opts.inputs) || opts.inputs.length === 0) {
    throw new Error('At least one audio file or directory is required');
  }
  const sepBin = resolveSeparator(opts.separator);
  const files = collectAudioFiles(opts.inputs, opts.recursive);
  const logger = makeLogger(Boolean(opts.json));

  let okCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const results = [];

  for (const file of files) {
    try {
      const res = separateOne(file, sepBin, opts);
      results.push(res);
      if (res.status === 'skipped') {
        skippedCount++;
        logger.log(`[SKIP] ${path.basename(file)} -> ${res.reason}`);
      } else {
        okCount++;
        const summary = Object.entries(res.outputs)
          .map(([k, v]) => `${k}:${path.basename(v.output)}(${v.duration.toFixed(1)}s)`)
          .join(', ');
        logger.log(`[OK]   ${path.basename(file)} -> ${summary}`);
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
    separator: sepBin,
    model: opts.model,
    modelDir: path.resolve(opts.modelDir),
    results,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.inputs.length === 0) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const summary = separateAudio(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(summary) + '\n');
  } else {
    console.log(
      `Summary: total=${summary.total}, ok=${summary.okCount}, skipped=${summary.skippedCount}, failed=${summary.failedCount}`
    );
  }
  if (!summary.ok) process.exit(1);
}

module.exports = {
  separateAudio,
  separateOne,
  collectAudioFiles,
  resolveSeparator,
  DEFAULT_MODEL,
  parseArgs,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

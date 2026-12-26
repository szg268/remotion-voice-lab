'use strict';
// Usage:
//   Single-shot (CustomVoice or Base voice clone):
//     node scripts/tts_cli.cjs --text "你好" --out hello.wav [--speaker Serena | --voice-prompt p.pt | --character dir] [--language Chinese|Auto] [--keep-icl] [--non-streaming|--streaming] [--sample-rate 48000] [--instruct "..."] [--atempo 1.0] [--pronounce <file>] [--model-dir <dir>] [--python <path>] [--json]
//   Batch from directory:
//     node scripts/tts_cli.cjs --input-dir <dir> --out-dir <dir> [--batch-size 2] [--force] [--pages ...] [--json]
//   Batch from storyboard JSON:
//     node scripts/tts_cli.cjs --storyboard <story.json> --out-dir <audio-dir> [--text-dir <dir>] [--batch-size 2] [--force] [--json]
//   Extract reusable Base voice clone prompt (.pt):
//     node scripts/tts_cli.cjs --extract-voice --ref-audio ref.wav (--ref-text "..." | --ref-text-file ref.txt | --x-vector-only) [--ref-language Japanese] --voice-prompt out.pt [--model-dir <dir>] [--python <path>] [--json]
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');
const {ROOT, ensureParentDir, makeLogger} = require('./lib/cli.cjs');

const pad = (n) => String(n).padStart(4, '0');

function printUsage() {
  console.log([
    'Usage:',
    '  node scripts/tts_cli.cjs --text <str> --out <file.wav> [options]',
    '  node scripts/tts_cli.cjs --input-dir <dir> --out-dir <dir> [options]',
    '  node scripts/tts_cli.cjs --storyboard <story.json> --out-dir <dir> [--text-dir <dir>] [options]',
    '  node scripts/tts_cli.cjs --extract-voice --ref-audio <file> --voice-prompt <out.pt> (--ref-text <str> | --ref-text-file <file> | --x-vector-only) [options]',
    'Options: [--speaker <name>] [--voice-prompt <file.pt>] [--ref-audio <file>] [--ref-text <str>] [--ref-text-file <file>] [--ref-language <lang>] [--x-vector-only] [--keep-icl] [--non-streaming|--streaming] [--character <dir-or-json>] [--language <lang>] [--sample-rate <hz>] [--instruct <str>] [--atempo 1.0] [--batch-size 2] [--pages <spec>] [--force] [--pronounce <file>] [--model-dir <dir>] [--python <path>] [--json]',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    text: null,
    out: null,
    inputDir: null,
    outDir: null,
    storyboard: null,
    textDir: null,
    extractVoice: false,
    voicePrompt: null,
    refAudio: null,
    refText: null,
    refTextFile: null,
    refLanguage: null,
    xVectorOnly: false,
    keepIcl: false,
    nonStreaming: null,
    character: null,
    speaker: null,
    language: null,
    sampleRate: null,
    instruct: null,
    pages: null,
    batchSize: parseInt(process.env.VOICE_BATCH_SIZE || '2', 10),
    atempo: null,
    force: false,
    pronounce: null,
    modelDir: null,
    python: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--text') opts.text = argv[++i];
    else if (a === '--out') opts.out = argv[++i] || '';
    else if (a === '--input-dir') opts.inputDir = argv[++i] || '';
    else if (a === '--out-dir') opts.outDir = argv[++i] || '';
    else if (a === '--storyboard') opts.storyboard = argv[++i] || '';
    else if (a === '--text-dir') opts.textDir = argv[++i] || '';
    else if (a === '--extract-voice') opts.extractVoice = true;
    else if (a === '--voice-prompt') opts.voicePrompt = argv[++i] || '';
    else if (a === '--ref-audio') opts.refAudio = argv[++i] || '';
    else if (a === '--ref-text') opts.refText = argv[++i];
    else if (a === '--ref-text-file') opts.refTextFile = argv[++i] || '';
    else if (a === '--ref-language') opts.refLanguage = argv[++i] || '';
    else if (a === '--x-vector-only') opts.xVectorOnly = true;
    else if (a === '--keep-icl') opts.keepIcl = true;
    else if (a === '--non-streaming') opts.nonStreaming = true;
    else if (a === '--streaming') opts.nonStreaming = false;
    else if (a === '--character') opts.character = argv[++i] || '';
    else if (a === '--speaker') opts.speaker = argv[++i] || '';
    else if (a === '--language') opts.language = argv[++i] || '';
    else if (a === '--sample-rate') opts.sampleRate = parseInt(argv[++i], 10);
    else if (a === '--instruct') opts.instruct = argv[++i];
    else if (a === '--pages') opts.pages = argv[++i] || '';
    else if (a === '--batch-size') opts.batchSize = parseInt(argv[++i], 10);
    else if (a === '--atempo') opts.atempo = parseFloat(argv[++i]);
    else if (a === '--force') opts.force = true;
    else if (a === '--pronounce') opts.pronounce = argv[++i] || '';
    else if (a === '--model-dir') opts.modelDir = argv[++i] || '';
    else if (a === '--python') opts.python = argv[++i] || '';
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else throw new Error(`Unexpected positional argument: ${a}`);
  }
  return opts;
}

function resolvePython(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.VOICE_PYTHON) return process.env.VOICE_PYTHON;
  const win = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
  const nix = path.join(ROOT, '.venv', 'bin', 'python');
  if (fs.existsSync(win)) return win;
  if (fs.existsSync(nix)) return nix;
  return win;
}

function writeStoryboardTexts(storyboardPath, textDir) {
  const absStory = path.resolve(storyboardPath);
  const data = JSON.parse(fs.readFileSync(absStory, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Storyboard JSON must be a non-empty array');
  }
  fs.rmSync(textDir, {recursive: true, force: true});
  fs.mkdirSync(textDir, {recursive: true});
  data.forEach((it, idx) => {
    const voice = it && typeof it.voice === 'string' ? it.voice.trim() : '';
    if (!voice) throw new Error(`Storyboard item ${idx + 1}: voice is required`);
    fs.writeFileSync(path.join(textDir, `${pad(idx + 1)}.txt`), voice + '\n', 'utf8');
  });
  return data.length;
}

function synthesize(rawOpts = {}) {
  const opts = {
    batchSize: parseInt(process.env.VOICE_BATCH_SIZE || '2', 10),
    ...rawOpts,
  };
  const logger = makeLogger(Boolean(opts.json));
  const pythonBin = resolvePython(opts.python);
  const ttsScript = path.join(ROOT, 'tts.py');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvl-tts-'));
  const reportFile = path.join(tmpDir, 'report.json');

  try {
    const args = [ttsScript, '--report', reportFile];
    const isSingle = opts.text != null;

    if (isSingle) {
      if (!opts.out) throw new Error('--out is required with --text');
      const absOut = path.resolve(opts.out);
      ensureParentDir(absOut);
      args.push('--text', String(opts.text), '--out', absOut);
    } else if (opts.extractVoice) {
      if (!opts.refAudio) throw new Error('--ref-audio is required with --extract-voice');
      if (!opts.voicePrompt) throw new Error('--voice-prompt is required with --extract-voice');
      const absPrompt = path.resolve(opts.voicePrompt);
      ensureParentDir(absPrompt);
      args.push(
        '--extract-voice',
        '--ref-audio', path.resolve(opts.refAudio),
        '--voice-prompt', absPrompt
      );
      if (opts.refText != null) args.push('--ref-text', String(opts.refText));
      if (opts.refTextFile) args.push('--ref-text-file', path.resolve(opts.refTextFile));
      if (opts.refLanguage) args.push('--ref-language', opts.refLanguage);
      if (opts.xVectorOnly) args.push('--x-vector-only');
    } else if (opts.storyboard) {
      if (!opts.outDir) throw new Error('--out-dir is required with --storyboard');
      const textDir = opts.textDir ? path.resolve(opts.textDir) : path.join(tmpDir, 'text');
      const absOutDir = path.resolve(opts.outDir);
      fs.mkdirSync(absOutDir, {recursive: true});
      writeStoryboardTexts(opts.storyboard, textDir);
      args.push('--input-dir', textDir, '--out-dir', absOutDir);
    } else if (opts.inputDir) {
      if (!opts.outDir) throw new Error('--out-dir is required with --input-dir');
      const absInDir = path.resolve(opts.inputDir);
      const absOutDir = path.resolve(opts.outDir);
      fs.mkdirSync(absOutDir, {recursive: true});
      args.push('--input-dir', absInDir, '--out-dir', absOutDir);
    } else {
      throw new Error('Specify one of: --text, --extract-voice, --storyboard, or --input-dir');
    }

    if (!isSingle && !opts.extractVoice) {
      if (!Number.isInteger(opts.batchSize) || opts.batchSize < 1) {
        throw new Error(`Invalid --batch-size: ${opts.batchSize}`);
      }
      args.push('--batch-size', String(opts.batchSize));
      if (opts.pages) args.push('--pages', opts.pages);
      if (opts.force) args.push('--force');
    }

    if (!opts.extractVoice) {
      if (opts.voicePrompt) args.push('--voice-prompt', path.resolve(opts.voicePrompt));
      if (opts.refAudio) args.push('--ref-audio', path.resolve(opts.refAudio));
      if (opts.refText != null) args.push('--ref-text', String(opts.refText));
      if (opts.refTextFile) args.push('--ref-text-file', path.resolve(opts.refTextFile));
      if (opts.refLanguage) args.push('--ref-language', opts.refLanguage);
      if (opts.xVectorOnly) args.push('--x-vector-only');
      if (opts.keepIcl) args.push('--keep-icl');
      if (opts.nonStreaming === true) args.push('--non-streaming');
      else if (opts.nonStreaming === false) args.push('--streaming');
      if (opts.character) args.push('--character', path.resolve(opts.character));
      if (opts.speaker) args.push('--speaker', opts.speaker);
      if (opts.language) args.push('--language', opts.language);
      if (opts.sampleRate != null) {
        if (!Number.isInteger(opts.sampleRate) || opts.sampleRate < 8000) {
          throw new Error(`Invalid --sample-rate: ${opts.sampleRate} (expected integer >= 8000)`);
        }
        args.push('--sample-rate', String(opts.sampleRate));
      }
      if (opts.instruct != null) args.push('--instruct', opts.instruct);
      if (Number.isFinite(opts.atempo)) args.push('--atempo', String(opts.atempo));
      if (opts.pronounce) args.push('--pronounce', path.resolve(opts.pronounce));
    }
    if (opts.modelDir) args.push('--model-dir', path.resolve(opts.modelDir));

    const modeLabel = opts.extractVoice ? 'extract-voice' : (isSingle ? 'single' : 'batch');
    logger.log(`[info] Running TTS (${modeLabel}) via ${pythonBin}`);
    const r = spawnSync(pythonBin, args, {
      cwd: ROOT,
      stdio: opts.json ? ['ignore', 2, 2] : 'inherit',
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });
    if (r.error) throw new Error(`Failed to execute Python TTS: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`tts.py exited with code ${r.status}`);

    if (!fs.existsSync(reportFile)) {
      throw new Error('tts.py finished without writing report JSON');
    }
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    return {ok: true, ...report};
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (opts.text == null && !opts.extractVoice && !opts.inputDir && !opts.storyboard)) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const result = synthesize(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else if (result.mode === 'extract_voice') {
    console.log(`[OK]   Voice prompt -> ${result.voice_prompt} (icl=${result.icl_mode}, spk=${JSON.stringify(result.spk_embedding_shape)})`);
  } else if (result.mode === 'single') {
    console.log(`[OK]   TTS -> ${result.output} (${result.duration_sec}s, ${result.sample_rate}Hz)`);
  } else {
    console.log(`[OK]   TTS batch -> ${result.out_dir} (${Object.keys(result.pages || {}).length} files, ${result.speech_total_sec}s)`);
  }
}

module.exports = {synthesize, resolvePython, parseArgs};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

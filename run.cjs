'use strict';
// Thin backward-compatible composer over standalone toolkit modules:
//   scripts/tts_cli.cjs -> scripts/make_srt.cjs -> scripts/render_video.cjs
// Usage:
//   node run.cjs <input.json>
//     [--out-dir <dir>]
//     [--out <video.mp4>]
//     [--srt <captions.srt>]
//     [--work-dir <dir>]
//     [--burn-subtitles]
//     [--reuse]
//     [--speaker <name>]
//     [--voice-prompt <file.pt>]
//     [--character <dir-or-json>]
//     [--language <lang>]
//     [--x-vector-only]
//     [--keep-icl]
//     [--sample-rate <hz>]
//     [--batch-size <n>]
//     [--model-dir <dir>]
//     [--python <path>]
//     [--ffprobe <path>]
//     [--json]
const fs = require('fs');
const path = require('path');
const {ROOT} = require('./scripts/lib/cli.cjs');
const {synthesize} = require('./scripts/tts_cli.cjs');
const {buildTimelineAndSrt, loadStoryboard} = require('./scripts/make_srt.cjs');
const {renderVideo} = require('./scripts/render_video.cjs');

const FPS = 30;
const GAP = 10;

function printUsage() {
  console.log(
    'Usage: node run.cjs <input.json> [--out-dir <dir>] [--out <video.mp4>] [--srt <captions.srt>] [--work-dir <dir>] [--burn-subtitles] [--reuse] [--speaker <name>] [--voice-prompt <file.pt>] [--character <dir-or-json>] [--language <lang>] [--x-vector-only] [--keep-icl] [--sample-rate <hz>] [--batch-size <n>] [--model-dir <dir>] [--python <path>] [--ffprobe <path>] [--json]'
  );
}

function parseArgs(argv) {
  const opts = {
    input: null,
    outDir: null,
    out: null,
    srt: null,
    workDir: null,
    burnSubtitles: false,
    reuse: false,
    speaker: null,
    voicePrompt: null,
    character: null,
    language: null,
    xVectorOnly: false,
    keepIcl: false,
    sampleRate: null,
    batchSize: parseInt(process.env.VOICE_BATCH_SIZE || '2', 10),
    modelDir: null,
    python: null,
    ffprobe: null,
    json: false,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--out-dir') opts.outDir = argv[++i] || '';
    else if (a === '--out') opts.out = argv[++i] || '';
    else if (a === '--srt') opts.srt = argv[++i] || '';
    else if (a === '--work-dir') opts.workDir = argv[++i] || '';
    else if (a === '--burn-subtitles') opts.burnSubtitles = true;
    else if (a === '--reuse') opts.reuse = true;
    else if (a === '--speaker') opts.speaker = argv[++i] || '';
    else if (a === '--voice-prompt') opts.voicePrompt = argv[++i] || '';
    else if (a === '--character') opts.character = argv[++i] || '';
    else if (a === '--language') opts.language = argv[++i] || '';
    else if (a === '--x-vector-only') opts.xVectorOnly = true;
    else if (a === '--keep-icl') opts.keepIcl = true;
    else if (a === '--sample-rate') opts.sampleRate = parseInt(argv[++i], 10);
    else if (a === '--batch-size') opts.batchSize = parseInt(argv[++i], 10);
    else if (a === '--model-dir') opts.modelDir = argv[++i] || '';
    else if (a === '--python') opts.python = argv[++i] || '';
    else if (a === '--ffprobe') opts.ffprobe = argv[++i] || '';
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else positional.push(a);
  }
  opts.input = positional[0] || null;
  return opts;
}

async function runPipeline(rawOpts = {}) {
  if (!rawOpts.input) throw new Error('Input JSON path is required');
  const input = path.resolve(rawOpts.input);
  const batchSize = rawOpts.batchSize != null
    ? Number(rawOpts.batchSize)
    : parseInt(process.env.VOICE_BATCH_SIZE || '2', 10);
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error(`Invalid --batch-size: ${rawOpts.batchSize} (expected integer >= 1)`);
  }

  const hasExplicitOutDir = Boolean(rawOpts.outDir);
  const hasExplicitOut = Boolean(rawOpts.out);
  const hasExplicitSrt = Boolean(rawOpts.srt);
  const hasExplicitWorkDir = Boolean(rawOpts.workDir);

  const outDir = hasExplicitOutDir ? path.resolve(rawOpts.outDir) : path.join(ROOT, 'build');
  const videoOut = hasExplicitOut ? path.resolve(rawOpts.out) : path.join(outDir, 'video.mp4');
  const srtOut = hasExplicitSrt
    ? path.resolve(rawOpts.srt)
    : hasExplicitOut
      ? path.join(path.dirname(videoOut), `${path.basename(videoOut, path.extname(videoOut))}.srt`)
      : path.join(outDir, 'captions.srt');
  const workDir = hasExplicitWorkDir
    ? path.resolve(rawOpts.workDir)
    : hasExplicitOutDir
      ? outDir
      : path.join(ROOT, 'build');

  const textDir = path.join(workDir, 'text');
  const audioDir = path.join(workDir, 'audio');
  const burnSubtitles = Boolean(rawOpts.burnSubtitles);
  const reuse = Boolean(rawOpts.reuse);
  const jsonMode = Boolean(rawOpts.json);

  // Validate storyboard before running TTS or touching audioDir.
  loadStoryboard(input);
  fs.mkdirSync(workDir, {recursive: true});

  if (reuse) {
    if (!fs.existsSync(audioDir)) {
      throw new Error(`--reuse: audio dir does not exist: ${audioDir}`);
    }
  } else {
    fs.rmSync(audioDir, {recursive: true, force: true});
    fs.mkdirSync(audioDir, {recursive: true});
    synthesize({
      storyboard: input,
      textDir,
      outDir: audioDir,
      speaker: rawOpts.speaker || null,
      voicePrompt: rawOpts.voicePrompt || null,
      character: rawOpts.character || null,
      language: rawOpts.language || null,
      xVectorOnly: Boolean(rawOpts.xVectorOnly),
      keepIcl: Boolean(rawOpts.keepIcl),
      sampleRate: rawOpts.sampleRate != null ? rawOpts.sampleRate : null,
      batchSize,
      modelDir: rawOpts.modelDir || null,
      python: rawOpts.python || null,
      force: true,
      json: jsonMode,
    });
  }

  const timeline = buildTimelineAndSrt({
    storyboard: input,
    audioDir,
    srt: srtOut,
    fps: FPS,
    gap: GAP,
    ffprobe: rawOpts.ffprobe || null,
  });

  await renderVideo({
    timelineObj: timeline,
    out: videoOut,
    workDir,
    burnSubtitles,
    codec: 'h264',
    ffprobe: rawOpts.ffprobe || null,
    json: jsonMode,
  });

  return {
    ok: true,
    input,
    video: videoOut,
    srt: srtOut,
    workDir,
    audioDir,
    burnSubtitles,
    fps: FPS,
    totalFrames: timeline.totalFrames,
    durationSec: timeline.durationSec,
    segmentsCount: timeline.segments.length,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const result = await runPipeline(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else {
    console.log(`Done: ${result.video}, ${result.srt} (burnSubtitles=${result.burnSubtitles})`);
  }
}

module.exports = {runPipeline, loadItems: loadStoryboard, parseArgs};

if (require.main === module) {
  main().catch((e) => {
    console.error(`Error: ${e && e.message ? e.message : e}`);
    process.exit(1);
  });
}

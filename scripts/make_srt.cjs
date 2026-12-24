'use strict';
// Usage:
//   node scripts/make_srt.cjs <story.json> --audio-dir <dir>
//     [--srt <captions.srt>]
//     [--manifest <timeline.json>]
//     [--fps 30]
//     [--gap 10]
//     [--ffprobe <path>]
//     [--json]
const fs = require('fs');
const path = require('path');
const {probeMedia, resolveFfprobe, ensureParentDir} = require('./lib/cli.cjs');

const DEFAULT_FPS = 30;
const DEFAULT_GAP = 10;
const MAX_VOICE = 60;

const pad = (n) => String(n).padStart(4, '0');

function printUsage() {
  console.log(
    'Usage: node scripts/make_srt.cjs <story.json> --audio-dir <dir> [--srt <captions.srt>] [--manifest <timeline.json>] [--fps 30] [--gap 10] [--ffprobe <path>] [--json]'
  );
}

function parseArgs(argv) {
  const opts = {
    storyboard: null,
    audioDir: null,
    srt: null,
    manifest: null,
    fps: DEFAULT_FPS,
    gap: DEFAULT_GAP,
    ffprobe: null,
    json: false,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--audio-dir') opts.audioDir = argv[++i] || '';
    else if (a === '--srt') opts.srt = argv[++i] || '';
    else if (a === '--manifest') opts.manifest = argv[++i] || '';
    else if (a === '--fps') opts.fps = parseInt(argv[++i], 10);
    else if (a === '--gap') opts.gap = parseInt(argv[++i], 10);
    else if (a === '--ffprobe') opts.ffprobe = argv[++i] || '';
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else positional.push(a);
  }
  opts.storyboard = positional[0] || null;
  return opts;
}

function loadStoryboard(file) {
  const absFile = path.resolve(file);
  const data = JSON.parse(fs.readFileSync(absFile, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Input must be a non-empty JSON array');
  }
  const base = path.dirname(absFile);
  return data.map((it, i) => {
    const n = i + 1;
    if (!it || typeof it !== 'object') throw new Error(`Item ${n}: must be an object`);
    const title = typeof it.title === 'string' ? it.title.trim() : '';
    const voice = typeof it.voice === 'string' ? it.voice.trim() : '';
    const subtitle = typeof it.subtitle === 'string' && it.subtitle.trim() ? it.subtitle.trim() : voice;
    if (!title) throw new Error(`Item ${n}: title is required`);
    if (!voice) throw new Error(`Item ${n}: voice is required`);
    const len = [...voice].length;
    if (len > MAX_VOICE) throw new Error(`Item ${n}: voice has ${len} chars, max ${MAX_VOICE}`);
    let image = null;
    if (it.image != null && it.image !== '') {
      if (typeof it.image !== 'string' || path.isAbsolute(it.image)) {
        throw new Error(`Item ${n}: image must be a relative path`);
      }
      image = path.resolve(base, it.image);
      if (!fs.existsSync(image) || !fs.statSync(image).isFile()) {
        throw new Error(`Item ${n}: image not found: ${it.image}`);
      }
    }
    return {title, voice, subtitle, image};
  });
}

function srtTime(frame, fps = DEFAULT_FPS) {
  const ms = Math.round((frame / fps) * 1000);
  const p = (v, w = 2) => String(v).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

function formatSrt(segments, fps = DEFAULT_FPS) {
  return segments
    .map((s, i) => `${i + 1}\n${srtTime(s.from, fps)} --> ${srtTime(s.from + s.audioFrames, fps)}\n${s.subtitle || s.voice}\n`)
    .join('\n');
}

function buildTimelineAndSrt(rawOpts = {}) {
  const storyboardPath = rawOpts.storyboard ? path.resolve(rawOpts.storyboard) : null;
  const audioDir = rawOpts.audioDir ? path.resolve(rawOpts.audioDir) : null;
  if (!storyboardPath) throw new Error('Storyboard JSON path is required');
  if (!audioDir) throw new Error('--audio-dir is required');
  if (!fs.existsSync(audioDir)) throw new Error(`Audio dir does not exist: ${audioDir}`);

  const fps = rawOpts.fps != null ? Number(rawOpts.fps) : DEFAULT_FPS;
  const gapFrames = rawOpts.gap != null ? Number(rawOpts.gap) : DEFAULT_GAP;
  if (!Number.isInteger(fps) || fps < 1) throw new Error(`Invalid fps: ${rawOpts.fps}`);
  if (!Number.isInteger(gapFrames) || gapFrames < 0) throw new Error(`Invalid gap: ${rawOpts.gap}`);

  const ffprobeBin = resolveFfprobe(rawOpts.ffprobe);
  const items = loadStoryboard(storyboardPath);

  const expected = new Set(items.map((_, i) => `${pad(i + 1)}.wav`));
  const extra = fs.readdirSync(audioDir).filter((f) => /\.wav$/i.test(f) && !expected.has(f));
  if (extra.length && !rawOpts.allowExtra) {
    throw new Error(`Unexpected audio files in ${audioDir}: ${extra.join(', ')}`);
  }

  let from = 0;
  const segments = items.map((it, i) => {
    const id = pad(i + 1);
    const wav = path.join(audioDir, `${id}.wav`);
    if (!fs.existsSync(wav)) throw new Error(`Missing audio: ${wav}`);
    const dur = probeMedia(wav, ffprobeBin).duration;
    if (!Number.isFinite(dur) || dur <= 0) throw new Error(`Invalid audio duration for ${wav}`);
    const audioFrames = Math.ceil(dur * fps - 1e-6);
    const seg = {
      id,
      title: it.title,
      voice: it.voice,
      subtitle: it.subtitle,
      audioPath: wav,
      imagePath: it.image,
      from,
      audioFrames,
      durationInFrames: audioFrames + gapFrames,
    };
    from += seg.durationInFrames;
    return seg;
  });

  const srtPath = rawOpts.srt ? path.resolve(rawOpts.srt) : null;
  if (srtPath) {
    ensureParentDir(srtPath);
    fs.writeFileSync(srtPath, formatSrt(segments, fps), 'utf8');
  }

  const manifest = {
    version: 1,
    fps,
    gapFrames,
    totalFrames: from,
    durationSec: Number((from / fps).toFixed(3)),
    sourceStoryboard: storyboardPath,
    audioDir,
    srt: srtPath,
    segments,
  };

  const manifestPath = rawOpts.manifest ? path.resolve(rawOpts.manifest) : null;
  if (manifestPath) {
    ensureParentDir(manifestPath);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }

  return {ok: true, manifestPath, ...manifest};
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.storyboard || !opts.audioDir) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const result = buildTimelineAndSrt(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else {
    console.log(
      `[OK]   timeline: ${result.segments.length} segments, ${result.totalFrames} frames (${result.durationSec}s @ ${result.fps}fps)` +
      (result.srt ? `, srt=${result.srt}` : '') +
      (result.manifestPath ? `, manifest=${result.manifestPath}` : '')
    );
  }
}

module.exports = {buildTimelineAndSrt, loadStoryboard, formatSrt, srtTime, parseArgs};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

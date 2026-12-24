'use strict';
// Usage:
//   From timeline manifest:
//     node scripts/render_video.cjs <timeline.json> --out <video.mp4> [--work-dir <dir>] [--burn-subtitles] [--codec h264] [--ffprobe <path>] [--json]
//   Directly from storyboard + existing audio:
//     node scripts/render_video.cjs --storyboard <story.json> --audio-dir <dir> --out <video.mp4> [--srt <out.srt>] [--work-dir <dir>] [--burn-subtitles] [--codec h264] [--fps 30] [--gap 10] [--ffprobe <path>] [--json]
const fs = require('fs');
const os = require('os');
const path = require('path');
const {ROOT, probeMedia, removeIfExists, ensureParentDir} = require('./lib/cli.cjs');
const {buildTimelineAndSrt} = require('./make_srt.cjs');

function printUsage() {
  console.log([
    'Usage:',
    '  node scripts/render_video.cjs <timeline.json> --out <video.mp4> [options]',
    '  node scripts/render_video.cjs --storyboard <story.json> --audio-dir <dir> --out <video.mp4> [--srt <out.srt>] [options]',
    'Options: [--work-dir <dir>] [--burn-subtitles] [--codec h264] [--fps 30] [--gap 10] [--ffprobe <path>] [--json]',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    manifest: null,
    storyboard: null,
    audioDir: null,
    out: null,
    srt: null,
    workDir: null,
    burnSubtitles: false,
    codec: 'h264',
    fps: 30,
    gap: 10,
    ffprobe: null,
    json: false,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--storyboard') opts.storyboard = argv[++i] || '';
    else if (a === '--audio-dir') opts.audioDir = argv[++i] || '';
    else if (a === '--out') opts.out = argv[++i] || '';
    else if (a === '--srt') opts.srt = argv[++i] || '';
    else if (a === '--work-dir') opts.workDir = argv[++i] || '';
    else if (a === '--burn-subtitles') opts.burnSubtitles = true;
    else if (a === '--codec') opts.codec = argv[++i] || 'h264';
    else if (a === '--fps') opts.fps = parseInt(argv[++i], 10);
    else if (a === '--gap') opts.gap = parseInt(argv[++i], 10);
    else if (a === '--ffprobe') opts.ffprobe = argv[++i] || '';
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else positional.push(a);
  }
  opts.manifest = positional[0] || null;
  return opts;
}

function requireFromRoot(name) {
  try {
    return require(require.resolve(name, {paths: [ROOT]}));
  } catch {
    throw new Error(`Cannot load ${name}; install it with: npm i remotion@4.0.545 @remotion/bundler@4.0.545 @remotion/renderer@4.0.545 react react-dom`);
  }
}

function loadManifest(file) {
  const abs = path.resolve(file);
  const data = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
  if (!data || !Array.isArray(data.segments) || data.segments.length === 0) {
    throw new Error(`Invalid timeline manifest (missing segments): ${abs}`);
  }
  return data;
}

async function renderVideo(rawOpts = {}) {
  if (!rawOpts.out) throw new Error('--out <video.mp4> is required');
  const videoOut = path.resolve(rawOpts.out);
  const burnSubtitles = Boolean(rawOpts.burnSubtitles);
  const codec = rawOpts.codec || 'h264';
  const jsonMode = Boolean(rawOpts.json);
  const logOut = jsonMode ? process.stderr : process.stdout;

  let timeline;
  if (rawOpts.timelineObj) {
    timeline = rawOpts.timelineObj;
  } else if (rawOpts.manifest) {
    timeline = loadManifest(rawOpts.manifest);
  } else if (rawOpts.storyboard && rawOpts.audioDir) {
    timeline = buildTimelineAndSrt({
      storyboard: rawOpts.storyboard,
      audioDir: rawOpts.audioDir,
      srt: rawOpts.srt || null,
      fps: rawOpts.fps,
      gap: rawOpts.gap,
      ffprobe: rawOpts.ffprobe,
    });
  } else {
    throw new Error('Provide either a <timeline.json> manifest or --storyboard with --audio-dir');
  }

  const ownsWorkDir = !rawOpts.workDir;
  const workDir = ownsWorkDir
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'rvl-render-'))
    : path.resolve(rawOpts.workDir);
  const publicDir = path.join(workDir, 'public');
  const bundleDir = path.join(workDir, 'bundle');
  const tmpOut = `${videoOut}.tmp.mp4`;

  try {
    fs.rmSync(publicDir, {recursive: true, force: true});
    fs.rmSync(bundleDir, {recursive: true, force: true});
    fs.mkdirSync(path.join(publicDir, 'audio'), {recursive: true});
    fs.mkdirSync(path.join(publicDir, 'images'), {recursive: true});
    ensureParentDir(videoOut);
    removeIfExists(tmpOut);

    const renderSegments = timeline.segments.map((seg, idx) => {
      const id = seg.id || String(idx + 1).padStart(4, '0');
      if (!seg.audioPath || !fs.existsSync(seg.audioPath)) {
        throw new Error(`Segment ${id}: audioPath not found: ${seg.audioPath}`);
      }
      const audioExt = path.extname(seg.audioPath).toLowerCase() || '.wav';
      const audioName = `${id}${audioExt}`;
      fs.copyFileSync(seg.audioPath, path.join(publicDir, 'audio', audioName));

      let image = null;
      if (seg.imagePath) {
        if (!fs.existsSync(seg.imagePath)) {
          throw new Error(`Segment ${id}: imagePath not found: ${seg.imagePath}`);
        }
        const imgName = `${id}${path.extname(seg.imagePath).toLowerCase()}`;
        fs.copyFileSync(seg.imagePath, path.join(publicDir, 'images', imgName));
        image = `images/${imgName}`;
      }

      return {
        title: seg.title,
        voice: seg.voice,
        subtitle: seg.subtitle || seg.voice,
        image,
        audio: `audio/${audioName}`,
        from: seg.from,
        audioFrames: seg.audioFrames,
        durationInFrames: seg.durationInFrames,
      };
    });

    const {bundle} = requireFromRoot('@remotion/bundler');
    const {renderMedia, selectComposition} = requireFromRoot('@remotion/renderer');
    const serveUrl = await bundle({
      entryPoint: path.join(ROOT, 'video.jsx'),
      publicDir,
      outDir: bundleDir,
    });
    const inputProps = {segments: renderSegments, burnSubtitles};
    const composition = await selectComposition({
      serveUrl,
      id: 'Main',
      inputProps,
      logLevel: jsonMode ? 'error' : 'info',
    });
    await renderMedia({
      composition,
      serveUrl,
      codec,
      outputLocation: tmpOut,
      inputProps,
      logLevel: jsonMode ? 'error' : 'info',
      onProgress: ({progress}) => logOut.write(`\rrender ${(progress * 100).toFixed(0)}%`),
    });
    logOut.write('\n');

    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
      throw new Error('Render produced no output or empty file');
    }
    const info = probeMedia(tmpOut, rawOpts.ffprobe);
    if (!info.video) throw new Error('Rendered output contains no video stream');

    removeIfExists(videoOut);
    fs.renameSync(tmpOut, videoOut);

    return {
      ok: true,
      video: videoOut,
      srt: timeline.srt || (rawOpts.srt ? path.resolve(rawOpts.srt) : null),
      burnSubtitles,
      codec,
      fps: timeline.fps || 30,
      totalFrames: timeline.totalFrames,
      durationSec: Number(info.duration.toFixed(3)),
      width: info.video.width,
      height: info.video.height,
      audioCount: info.audios.length,
      bytes: info.size,
      segmentsCount: renderSegments.length,
    };
  } catch (err) {
    removeIfExists(tmpOut);
    throw err;
  } finally {
    if (ownsWorkDir) {
      fs.rmSync(workDir, {recursive: true, force: true});
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.out || (!opts.manifest && !(opts.storyboard && opts.audioDir))) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const result = await renderVideo(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else {
    console.log(`[OK]   render -> ${result.video} (${result.width}x${result.height}, ${result.totalFrames} frames, ${result.durationSec}s, burnSubtitles=${result.burnSubtitles})`);
  }
}

module.exports = {renderVideo, parseArgs};

if (require.main === module) {
  main().catch((err) => {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

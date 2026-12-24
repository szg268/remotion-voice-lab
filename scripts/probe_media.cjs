'use strict';
// Usage:
//   node scripts/probe_media.cjs <file-or-dir>... [--recursive] [--ffprobe <path>] [--json]
const fs = require('fs');
const path = require('path');
const {probeMedia, resolveFfprobe} = require('./lib/cli.cjs');

const MEDIA_EXTS = new Set([
  '.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.m4v', '.ts',
  '.mp3', '.wav', '.flac', '.aac', '.m4a', '.ogg', '.opus', '.wma',
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff',
]);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff']);

function printUsage() {
  console.log('Usage: node scripts/probe_media.cjs <file-or-dir>... [--recursive] [--ffprobe <path>] [--json]');
}

function parseArgs(argv) {
  const opts = {
    targets: [],
    recursive: false,
    ffprobe: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--recursive' || a === '-r') opts.recursive = true;
    else if (a === '--ffprobe') opts.ffprobe = argv[++i] || '';
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else opts.targets.push(a);
  }
  return opts;
}

function classifyMedia(file, info) {
  const ext = path.extname(file).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (info.video) return 'video';
  if (info.audios.length > 0) return 'audio';
  return 'other';
}

function probeFile(file, ffprobeBin) {
  const info = probeMedia(file, resolveFfprobe(ffprobeBin));
  const mediaType = classifyMedia(info.path, info);
  return {
    path: info.path,
    type: mediaType,
    format: info.formatName,
    size: info.size,
    duration: info.duration,
    bitRate: info.bitRate,
    video: info.video,
    audios: info.audios,
    audioCount: info.audios.length,
    subtitles: info.subtitles,
    tags: info.tags,
  };
}

function collectFiles(targets, recursive) {
  const out = [];
  const seen = new Set();

  function walk(dir) {
    const entries = fs.readdirSync(dir, {withFileTypes: true});
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (recursive) walk(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (MEDIA_EXTS.has(ext)) {
          const abs = path.resolve(full);
          const key = abs.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            out.push(abs);
          }
        }
      }
    }
  }

  for (const raw of targets) {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs)) throw new Error(`Target not found: ${abs}`);
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      walk(abs);
    } else if (st.isFile()) {
      const key = abs.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(abs);
      }
    }
  }
  return out;
}

function probeTargets(rawOpts = {}) {
  const opts = {
    targets: [],
    recursive: false,
    ffprobe: null,
    ...rawOpts,
  };
  if (!Array.isArray(opts.targets) || opts.targets.length === 0) {
    throw new Error('At least one file or directory is required');
  }
  const files = collectFiles(opts.targets, opts.recursive);
  const results = [];
  let failedCount = 0;

  for (const file of files) {
    try {
      results.push({ok: true, ...probeFile(file, opts.ffprobe)});
    } catch (err) {
      failedCount++;
      results.push({
        ok: false,
        path: file,
        error: err && err.message ? err.message : String(err),
      });
    }
  }

  return {
    ok: failedCount === 0,
    count: files.length,
    failedCount,
    items: results,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.targets.length === 0) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const report = probeTargets(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(report) + '\n');
  } else {
    for (const it of report.items) {
      if (!it.ok) {
        console.error(`[FAIL] ${it.path}: ${it.error}`);
        continue;
      }
      const parts = [it.type];
      if (it.video) {
        const hdr = it.video.isHdr ? `HDR(${it.video.colorTransfer})` : 'SDR';
        parts.push(`${it.video.codec} ${it.video.width}x${it.video.height} ${it.video.fps || '?'}fps ${it.video.pixFmt} ${hdr}`);
      }
      if (it.audioCount > 0) {
        const a0 = it.audios[0];
        parts.push(`${it.audioCount}a(${a0.codec} ${a0.sampleRate || '?'}Hz ${a0.channels || '?'}ch)`);
      }
      if (it.duration > 0) parts.push(`${it.duration.toFixed(3)}s`);
      console.log(`[OK]   ${it.path} :: ${parts.join(' | ')}`);
    }
  }
  if (!report.ok) process.exit(1);
}

module.exports = {probeTargets, probeFile, parseArgs};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

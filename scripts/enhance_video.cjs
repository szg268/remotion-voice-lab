'use strict';
// Usage:
//   node scripts/enhance_video.cjs <input> <output>
//     [--mode upscale|hdr|both]
//     [--width <W>] [--height <H>]
//     [--vsr-quality 1..4]
//     [--codec hevc|av1|h264]
//     [--nvencc <path>]
//     [--ffprobe <path>]
//     [--copy-srt]
//     [--fallback-sdr]
//     [--force]
//     [--json]
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

function printUsage() {
  console.log(
    'Usage: node scripts/enhance_video.cjs <input> <output> [--mode upscale|hdr|both] [--width <W>] [--height <H>] [--vsr-quality 1..4] [--codec hevc|av1|h264] [--nvencc <path>] [--ffprobe <path>] [--copy-srt] [--fallback-sdr] [--force] [--json]'
  );
}

function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    mode: 'upscale',
    width: null,
    height: null,
    vsrQuality: 2,
    codec: null,
    nvencc: null,
    ffprobe: null,
    copySrt: false,
    fallbackSdr: false,
    force: false,
    json: false,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--mode') {
      opts.mode = String(argv[++i] || '').toLowerCase();
    } else if (a === '--width') {
      opts.width = parseInt(argv[++i], 10);
    } else if (a === '--height') {
      opts.height = parseInt(argv[++i], 10);
    } else if (a === '--vsr-quality') {
      opts.vsrQuality = parseInt(argv[++i], 10);
    } else if (a === '--codec') {
      opts.codec = String(argv[++i] || '').toLowerCase();
    } else if (a === '--nvencc') {
      opts.nvencc = argv[++i] || '';
    } else if (a === '--ffprobe') {
      opts.ffprobe = argv[++i] || '';
    } else if (a === '--copy-srt') {
      opts.copySrt = true;
    } else if (a === '--fallback-sdr') {
      opts.fallbackSdr = true;
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a.startsWith('--')) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      positional.push(a);
    }
  }
  opts.input = positional[0] || null;
  opts.output = positional[1] || null;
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

function resolveNvenc(explicit) {
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`NVEncC binary not found: ${resolved}`);
    }
    return resolved;
  }
  if (process.env.NVENCC_BIN) {
    const resolved = path.resolve(process.env.NVENCC_BIN);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  }
  const direct = path.join(ROOT, 'tools', 'nvencc', 'NVEncC64.exe');
  if (fs.existsSync(direct)) return direct;
  const nested = findFileRecursive(path.join(ROOT, 'tools', 'nvencc'), 'NVEncC64.exe');
  if (nested) return nested;
  const probe = spawnSync('where.exe', ['NVEncC64.exe'], {encoding: 'utf8'});
  if (probe.status === 0 && probe.stdout) {
    const first = probe.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  }
  throw new Error('NVEncC64.exe not found (checked --nvencc, NVENCC_BIN, tools/nvencc/, PATH)');
}

function resolveFfprobe(explicit) {
  return explicit || process.env.FFPROBE_BIN || 'ffprobe';
}

function probeMedia(file, ffprobeBin) {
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
  const video = streams.find((s) => s.codec_type === 'video');
  const audios = streams.filter((s) => s.codec_type === 'audio');
  if (!video) throw new Error(`No video stream found in ${file}`);
  const duration = parseFloat((data.format && data.format.duration) || video.duration || '0');
  const nbFrames = video.nb_frames ? parseInt(video.nb_frames, 10) : null;
  let fps = null;
  if (video.avg_frame_rate && video.avg_frame_rate.includes('/')) {
    const [num, den] = video.avg_frame_rate.split('/').map(Number);
    if (den > 0 && Number.isFinite(num / den)) fps = num / den;
  }
  return {
    width: video.width,
    height: video.height,
    codec: video.codec_name || '',
    pixFmt: video.pix_fmt || '',
    colorPrimaries: video.color_primaries || '',
    colorTransfer: video.color_transfer || '',
    colorSpace: video.color_space || '',
    fps,
    duration: Number.isFinite(duration) ? duration : 0,
    nbFrames: Number.isFinite(nbFrames) ? nbFrames : null,
    audioCount: audios.length,
  };
}

function ensureEven(n) {
  const v = Math.max(2, Math.round(n));
  return v % 2 === 0 ? v : v + 1;
}

function computeTargetRes(src, reqW, reqH) {
  const hasW = Number.isFinite(reqW) && reqW > 0;
  const hasH = Number.isFinite(reqH) && reqH > 0;
  if (hasW && hasH) return {width: ensureEven(reqW), height: ensureEven(reqH)};
  if (hasW) {
    return {
      width: ensureEven(reqW),
      height: ensureEven((src.height * reqW) / src.width),
    };
  }
  if (hasH) {
    return {
      width: ensureEven((src.width * reqH) / src.height),
      height: ensureEven(reqH),
    };
  }
  return {width: 1920, height: 1080};
}

function isTenBitPixFmt(pixFmt) {
  return /10(le|be)?$|p010/i.test(pixFmt || '');
}

function removeIfExists(file) {
  try {
    if (file && fs.existsSync(file)) fs.rmSync(file, {force: true});
  } catch {
    // best-effort cleanup
  }
}

function sidecarSrtPath(videoPath) {
  return path.join(path.dirname(videoPath), `${path.basename(videoPath, path.extname(videoPath))}.srt`);
}

function handleSidecarSrt(inputPath, outputPath, copySrt) {
  const sourceSrtCandidate = sidecarSrtPath(inputPath);
  const sourceSrt = fs.existsSync(sourceSrtCandidate) && fs.statSync(sourceSrtCandidate).isFile()
    ? sourceSrtCandidate
    : null;
  let copiedSrt = null;
  if (copySrt && sourceSrt) {
    const destSrt = sidecarSrtPath(outputPath);
    fs.mkdirSync(path.dirname(destSrt), {recursive: true});
    if (path.resolve(sourceSrt) !== path.resolve(destSrt)) {
      fs.copyFileSync(sourceSrt, destSrt);
    }
    copiedSrt = destSrt;
  }
  return {
    policy: 'external-srt-untouched',
    sourceSrt,
    copiedSrt,
  };
}

function enhanceVideo(rawOpts = {}) {
  const opts = {
    mode: 'upscale',
    width: null,
    height: null,
    vsrQuality: 2,
    codec: null,
    nvencc: null,
    ffprobe: null,
    copySrt: false,
    fallbackSdr: false,
    force: false,
    json: false,
    ...rawOpts,
  };
  if (!opts.input || !opts.output) throw new Error('Input and output paths are required');
  if (!['upscale', 'hdr', 'both'].includes(opts.mode)) {
    throw new Error(`Invalid --mode: ${opts.mode} (expected upscale, hdr, or both)`);
  }
  if (!Number.isFinite(opts.vsrQuality) || opts.vsrQuality < 1 || opts.vsrQuality > 4) {
    throw new Error(`Invalid --vsr-quality: ${opts.vsrQuality} (expected 1..4)`);
  }
  if (opts.codec && !['hevc', 'av1', 'h264'].includes(opts.codec)) {
    throw new Error(`Invalid --codec: ${opts.codec} (expected hevc, av1, or h264)`);
  }

  const log = (...args) => {
    if (opts.json) console.error(...args);
    else console.log(...args);
  };
  const warn = (...args) => console.warn(...args);

  const inputPath = path.resolve(opts.input);
  const outputPath = path.resolve(opts.output);
  if (!fs.existsSync(inputPath) || !fs.statSync(inputPath).isFile()) {
    throw new Error(`Input file not found: ${inputPath}`);
  }

  const ffprobeBin = resolveFfprobe(opts.ffprobe);
  const src = probeMedia(inputPath, ffprobeBin);
  const wantsUpscale = opts.mode === 'upscale' || opts.mode === 'both';
  const wantsHdr = opts.mode === 'hdr' || opts.mode === 'both';

  const isAlreadyHdr = HDR_TRANSFERS.has(String(src.colorTransfer).toLowerCase());
  let doHdr = wantsHdr;
  if (wantsHdr && isAlreadyHdr && !opts.force) {
    warn(`[info] Source already uses HDR transfer (${src.colorTransfer}); skipping TrueHDR conversion.`);
    doHdr = false;
  }

  let effectiveMode = 'skip';
  if (wantsUpscale && doHdr) effectiveMode = 'both';
  else if (wantsUpscale) effectiveMode = 'upscale';
  else if (doHdr) effectiveMode = 'hdr';

  if (effectiveMode === 'skip') {
    fs.mkdirSync(path.dirname(outputPath), {recursive: true});
    if (path.resolve(inputPath) !== path.resolve(outputPath)) {
      fs.copyFileSync(inputPath, outputPath);
    }
    const subtitles = handleSidecarSrt(inputPath, outputPath, opts.copySrt);
    return {
      ok: true,
      skipped: true,
      reason: `Source already HDR (${src.colorTransfer})`,
      input: inputPath,
      output: outputPath,
      source: src,
      subtitles,
    };
  }

  const targetRes = wantsUpscale
    ? computeTargetRes(src, opts.width, opts.height)
    : {width: src.width, height: src.height};

  if (wantsUpscale && src.width >= targetRes.width && src.height >= targetRes.height) {
    warn(
      `[warn] Source resolution (${src.width}x${src.height}) is already >= target (${targetRes.width}x${targetRes.height}).`
    );
  }

  const codec = opts.codec || (doHdr ? 'hevc' : 'h264');
  if (doHdr && codec === 'h264') {
    throw new Error('HDR 10-bit output requires --codec hevc or av1 (not h264).');
  }

  const tmpOut = `${outputPath}.tmp.mp4`;
  let failedStage = 'resolve-nvencc';
  try {
    const nvenccBin = resolveNvenc(opts.nvencc);

    // Subtitles are kept strictly external (.srt) and never passed to NVEncC.
    const args = ['-i', inputPath];
    if (wantsUpscale) {
      args.push(
        '--vpp-resize', `algo=ngx-vsr,vsr-quality=${opts.vsrQuality}`,
        '--output-res', `${targetRes.width}x${targetRes.height}`
      );
    }
    if (doHdr) {
      args.push('--vpp-ngx-truehdr');
    }
    args.push('--codec', codec);
    if (doHdr) {
      args.push(
        '--output-depth', '10',
        '--colorprim', 'bt2020',
        '--transfer', 'smpte2084',
        '--colormatrix', 'bt2020nc'
      );
    }
    if (src.audioCount > 0) {
      args.push('--audio-copy');
    }
    args.push('-o', tmpOut);

    fs.mkdirSync(path.dirname(outputPath), {recursive: true});
    removeIfExists(tmpOut);

    failedStage = 'run-nvencc';
    log(`[info] Running: ${path.basename(nvenccBin)} ${args.join(' ')}`);
    const r = spawnSync(nvenccBin, args, {
      cwd: path.dirname(nvenccBin),
      stdio: opts.json ? ['ignore', 2, 2] : 'inherit',
    });
    if (r.error) throw new Error(`Failed to execute NVEncC: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`NVEncC exited with code ${r.status}`);

    failedStage = 'verify-output';
    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
      throw new Error('NVEncC produced no output or empty file');
    }
    const dst = probeMedia(tmpOut, ffprobeBin);
    if (dst.width !== targetRes.width || dst.height !== targetRes.height) {
      throw new Error(
        `Output resolution mismatch: expected ${targetRes.width}x${targetRes.height}, got ${dst.width}x${dst.height}`
      );
    }
    if (src.duration > 0 && Math.abs(dst.duration - src.duration) > 0.5) {
      throw new Error(
        `Output duration mismatch: source ${src.duration.toFixed(3)}s, output ${dst.duration.toFixed(3)}s`
      );
    }
    if (dst.audioCount !== src.audioCount) {
      throw new Error(
        `Audio stream count mismatch: source ${src.audioCount}, output ${dst.audioCount}`
      );
    }
    if (doHdr) {
      if (!isTenBitPixFmt(dst.pixFmt)) {
        throw new Error(`Expected 10-bit pixel format for HDR output, got: ${dst.pixFmt}`);
      }
      if (dst.colorPrimaries.toLowerCase() !== 'bt2020') {
        throw new Error(`Expected color_primaries=bt2020, got: ${dst.colorPrimaries}`);
      }
      if (dst.colorTransfer.toLowerCase() !== 'smpte2084') {
        throw new Error(`Expected color_transfer=smpte2084, got: ${dst.colorTransfer}`);
      }
      if (dst.colorSpace.toLowerCase() !== 'bt2020nc') {
        throw new Error(`Expected color_space=bt2020nc, got: ${dst.colorSpace}`);
      }
    }

    removeIfExists(outputPath);
    fs.renameSync(tmpOut, outputPath);

    const subtitles = handleSidecarSrt(inputPath, outputPath, opts.copySrt);
    const bytes = fs.statSync(outputPath).size;
    return {
      ok: true,
      fallback: false,
      mode: effectiveMode,
      nvencc: nvenccBin,
      input: inputPath,
      output: outputPath,
      bytes,
      source: src,
      result: dst,
      subtitles,
    };
  } catch (err) {
    removeIfExists(tmpOut);
    const reason = err && err.message ? err.message : String(err);
    if (opts.fallbackSdr) {
      fs.mkdirSync(path.dirname(outputPath), {recursive: true});
      if (path.resolve(inputPath) !== path.resolve(outputPath)) {
        fs.copyFileSync(inputPath, outputPath);
      }
      const subtitles = handleSidecarSrt(inputPath, outputPath, opts.copySrt);
      warn(`[warn] Enhancement failed at "${failedStage}": ${reason}`);
      warn(`[warn] SDR fallback preserved at: ${outputPath}`);
      return {
        ok: true,
        fallback: true,
        mode: opts.mode,
        failedStage,
        reason,
        input: inputPath,
        output: outputPath,
        subtitles,
      };
    }
    throw new Error(`[${failedStage}] ${reason}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input || !opts.output) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const result = enhanceVideo(opts);
  process.stdout.write(JSON.stringify(result) + '\n');
}

module.exports = {enhanceVideo, probeMedia, resolveNvenc, parseArgs};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

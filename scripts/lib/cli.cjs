'use strict';
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const HDR_TRANSFERS = new Set(['smpte2084', 'arib-std-b67']);

function findFileRecursive(dir, targetName) {
  if (!dir || !fs.existsSync(dir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch {
    return null;
  }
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

function resolveBinary(explicit, envVar, localCandidates = [], pathNames = []) {
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Binary not found: ${resolved}`);
    }
    return resolved;
  }
  if (envVar && process.env[envVar]) {
    const resolved = path.resolve(process.env[envVar]);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
    return process.env[envVar];
  }
  for (const cand of localCandidates) {
    if (!cand) continue;
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
      for (const name of pathNames) {
        const hit = findFileRecursive(cand, name);
        if (hit) return hit;
      }
    }
  }
  for (const name of pathNames) {
    const probe = spawnSync('where.exe', [name], {encoding: 'utf8', windowsHide: true});
    if (probe.status === 0 && probe.stdout) {
      const first = probe.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    }
  }
  return null;
}

function resolveFfmpeg(explicit) {
  return explicit || process.env.FFMPEG_BIN || 'ffmpeg';
}

function resolveFfprobe(explicit) {
  return explicit || process.env.FFPROBE_BIN || 'ffprobe';
}

function parseRate(rate) {
  if (!rate || typeof rate !== 'string' || !rate.includes('/')) return null;
  const [num, den] = rate.split('/').map(Number);
  if (den > 0 && Number.isFinite(num / den)) return Number((num / den).toFixed(4));
  return null;
}

function isTenBitPixFmt(pixFmt) {
  return /10(le|be)?$|p010/i.test(pixFmt || '');
}

function probeMedia(file, ffprobeBin) {
  const absFile = path.resolve(file);
  if (!fs.existsSync(absFile) || !fs.statSync(absFile).isFile()) {
    throw new Error(`Media file not found: ${absFile}`);
  }
  const bin = resolveFfprobe(ffprobeBin);
  const r = spawnSync(
    bin,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', absFile],
    {encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, windowsHide: true}
  );
  if (r.error) throw new Error(`Failed to run ${bin}: ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`ffprobe failed for ${absFile}: ${(r.stderr || '').trim()}`);
  }
  const raw = JSON.parse(r.stdout);
  const streams = Array.isArray(raw.streams) ? raw.streams : [];
  const fmt = raw.format || {};

  const videoStream = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic === 1)) || null;
  const audioStreams = streams.filter((s) => s.codec_type === 'audio');
  const subtitleStreams = streams.filter((s) => s.codec_type === 'subtitle');

  const duration = parseFloat(fmt.duration || (videoStream && videoStream.duration) || (audioStreams[0] && audioStreams[0].duration) || '0');
  const bitRate = fmt.bit_rate ? parseInt(fmt.bit_rate, 10) : null;
  const size = fs.statSync(absFile).size;

  const video = videoStream
    ? {
        index: videoStream.index,
        codec: videoStream.codec_name || '',
        profile: videoStream.profile || '',
        width: videoStream.width || 0,
        height: videoStream.height || 0,
        pixFmt: videoStream.pix_fmt || '',
        is10Bit: isTenBitPixFmt(videoStream.pix_fmt || ''),
        fps: parseRate(videoStream.avg_frame_rate) || parseRate(videoStream.r_frame_rate),
        nbFrames: videoStream.nb_frames ? parseInt(videoStream.nb_frames, 10) : null,
        colorPrimaries: videoStream.color_primaries || '',
        colorTransfer: videoStream.color_transfer || '',
        colorSpace: videoStream.color_space || '',
        isHdr: HDR_TRANSFERS.has(String(videoStream.color_transfer || '').toLowerCase()),
      }
    : null;

  const audios = audioStreams.map((a) => ({
    index: a.index,
    codec: a.codec_name || '',
    sampleRate: a.sample_rate ? parseInt(a.sample_rate, 10) : null,
    channels: a.channels || null,
    channelLayout: a.channel_layout || '',
    bitRate: a.bit_rate ? parseInt(a.bit_rate, 10) : null,
    duration: a.duration ? parseFloat(a.duration) : null,
    language: (a.tags && a.tags.language) || '',
  }));

  const subtitles = subtitleStreams.map((s) => ({
    index: s.index,
    codec: s.codec_name || '',
    language: (s.tags && s.tags.language) || '',
    title: (s.tags && s.tags.title) || '',
  }));

  return {
    path: absFile,
    size,
    duration: Number.isFinite(duration) ? duration : 0,
    bitRate: Number.isFinite(bitRate) ? bitRate : null,
    formatName: fmt.format_name || '',
    tags: fmt.tags || {},
    video,
    audios,
    subtitles,
    raw,
  };
}

function removeIfExists(file) {
  try {
    if (file && fs.existsSync(file)) fs.rmSync(file, {force: true});
  } catch {
    // best-effort cleanup
  }
}

function ensureParentDir(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), {recursive: true});
}

function makeLogger(jsonMode) {
  return {
    log: (...args) => {
      if (jsonMode) console.error(...args);
      else console.log(...args);
    },
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args),
  };
}

module.exports = {
  ROOT,
  HDR_TRANSFERS,
  findFileRecursive,
  resolveBinary,
  resolveFfmpeg,
  resolveFfprobe,
  probeMedia,
  isTenBitPixFmt,
  removeIfExists,
  ensureParentDir,
  makeLogger,
};

'use strict';
// Usage:
//   node scripts/audio_tool.cjs extract <input> <output> [--stream 0] [--sample-rate <hz>] [--channels <n>] [--bitrate 320k]
//   node scripts/audio_tool.cjs trim <input> <output> [--start <sec>] [--duration <sec> | --end <sec>] [--reencode]
//   node scripts/audio_tool.cjs convert <input> <output> [--sample-rate <hz>] [--channels <n>] [--bitrate 320k] [--codec <name>]
//   node scripts/audio_tool.cjs loudnorm <input> <output> [--i -16] [--tp -1.5] [--lra 11]
//   node scripts/audio_tool.cjs mix <voice> <bgm> <output> [--voice-volume 1.0] [--bgm-volume 0.18] [--duration first|shortest|longest] [--fade-out 0]
// Common flags: [--ffmpeg <path>] [--ffprobe <path>] [--overwrite] [--json]
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');
const {
  resolveFfmpeg,
  resolveFfprobe,
  probeMedia,
  removeIfExists,
  ensureParentDir,
  makeLogger,
} = require('./lib/cli.cjs');

const COMMANDS = new Set(['extract', 'trim', 'convert', 'loudnorm', 'mix']);

function printUsage() {
  console.log([
    'Usage:',
    '  node scripts/audio_tool.cjs extract <input> <output> [--stream 0] [--sample-rate <hz>] [--channels <n>] [--bitrate 320k]',
    '  node scripts/audio_tool.cjs trim <input> <output> [--start <sec>] [--duration <sec> | --end <sec>] [--reencode]',
    '  node scripts/audio_tool.cjs convert <input> <output> [--sample-rate <hz>] [--channels <n>] [--bitrate 320k] [--codec <name>]',
    '  node scripts/audio_tool.cjs loudnorm <input> <output> [--i -16] [--tp -1.5] [--lra 11]',
    '  node scripts/audio_tool.cjs mix <voice> <bgm> <output> [--voice-volume 1.0] [--bgm-volume 0.18] [--duration first|shortest|longest] [--fade-out 0]',
    'Common: [--ffmpeg <path>] [--ffprobe <path>] [--overwrite] [--json]',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    command: null,
    positional: [],
    stream: 0,
    sampleRate: null,
    channels: null,
    bitrate: '320k',
    codec: null,
    start: null,
    duration: null,
    end: null,
    reencode: false,
    i: -16,
    tp: -1.5,
    lra: 11,
    voiceVolume: 1.0,
    bgmVolume: 0.18,
    mixDuration: 'first',
    fadeOut: 0,
    ffmpeg: null,
    ffprobe: null,
    overwrite: false,
    json: false,
    help: false,
  };
  let startIdx = 0;
  if (argv[0] && COMMANDS.has(argv[0].toLowerCase())) {
    opts.command = argv[0].toLowerCase();
    startIdx = 1;
  }
  for (let i = startIdx; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--stream') opts.stream = parseInt(argv[++i], 10);
    else if (a === '--sample-rate') opts.sampleRate = parseInt(argv[++i], 10);
    else if (a === '--channels') opts.channels = parseInt(argv[++i], 10);
    else if (a === '--bitrate') opts.bitrate = argv[++i] || '320k';
    else if (a === '--codec') opts.codec = argv[++i] || '';
    else if (a === '--start') opts.start = parseFloat(argv[++i]);
    else if (a === '--duration') {
      const raw = argv[++i];
      if (opts.command === 'mix') opts.mixDuration = String(raw || 'first').toLowerCase();
      else opts.duration = parseFloat(raw);
    } else if (a === '--end') opts.end = parseFloat(argv[++i]);
    else if (a === '--reencode') opts.reencode = true;
    else if (a === '--i') opts.i = parseFloat(argv[++i]);
    else if (a === '--tp') opts.tp = parseFloat(argv[++i]);
    else if (a === '--lra') opts.lra = parseFloat(argv[++i]);
    else if (a === '--voice-volume') opts.voiceVolume = parseFloat(argv[++i]);
    else if (a === '--bgm-volume') opts.bgmVolume = parseFloat(argv[++i]);
    else if (a === '--fade-out') opts.fadeOut = parseFloat(argv[++i]);
    else if (a === '--ffmpeg') opts.ffmpeg = argv[++i] || '';
    else if (a === '--ffprobe') opts.ffprobe = argv[++i] || '';
    else if (a === '--overwrite') opts.overwrite = true;
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    else opts.positional.push(a);
  }
  return opts;
}

function defaultCodecForExt(ext, bitrate) {
  const e = String(ext || '').toLowerCase();
  if (e === '.wav') return ['-c:a', 'pcm_s16le'];
  if (e === '.mp3') return ['-c:a', 'libmp3lame', '-b:a', bitrate || '320k', '-id3v2_version', '3'];
  if (e === '.flac') return ['-c:a', 'flac'];
  if (e === '.aac' || e === '.m4a') return ['-c:a', 'aac', '-b:a', bitrate || '192k'];
  if (e === '.ogg') return ['-c:a', 'libvorbis', '-b:a', bitrate || '192k'];
  if (e === '.opus') return ['-c:a', 'libopus', '-b:a', bitrate || '128k'];
  return [];
}

function buildEncodeArgs(outPath, opts = {}) {
  const args = [];
  if (opts.codec) {
    args.push('-c:a', opts.codec);
    if (opts.bitrate && opts.codec !== 'pcm_s16le' && opts.codec !== 'flac' && opts.codec !== 'copy') {
      args.push('-b:a', opts.bitrate);
    }
  } else {
    args.push(...defaultCodecForExt(path.extname(outPath), opts.bitrate));
  }
  if (Number.isFinite(opts.sampleRate) && opts.sampleRate > 0) {
    args.push('-ar', String(opts.sampleRate));
  }
  if (Number.isFinite(opts.channels) && opts.channels > 0) {
    args.push('-ac', String(opts.channels));
  }
  return args;
}

function runFfmpegAtomic(command, outputPath, buildArgsFn, opts = {}) {
  const absOut = path.resolve(outputPath);
  const ext = path.extname(absOut) || '.wav';
  if (fs.existsSync(absOut) && !opts.overwrite) {
    throw new Error(`Output already exists (use --overwrite to replace): ${absOut}`);
  }
  ensureParentDir(absOut);
  const tmpOut = `${absOut}.tmp${ext}`;
  removeIfExists(tmpOut);

  const ffmpegBin = resolveFfmpeg(opts.ffmpeg);
  const ffprobeBin = resolveFfprobe(opts.ffprobe);
  const logger = makeLogger(Boolean(opts.json));
  const args = ['-y', '-loglevel', 'error', ...buildArgsFn(tmpOut), tmpOut];

  try {
    logger.log(`[info] ${command}: ${path.basename(ffmpegBin)} ${args.join(' ')}`);
    const r = spawnSync(ffmpegBin, args, {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.error) throw new Error(`Failed to run ${ffmpegBin}: ${r.error.message}`);
    if (r.status !== 0) {
      throw new Error(`ffmpeg exited with code ${r.status}: ${(r.stderr || '').trim()}`);
    }
    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
      throw new Error('ffmpeg produced empty output');
    }
    const info = probeMedia(tmpOut, ffprobeBin);
    if (info.audios.length === 0) {
      throw new Error('Output file contains no audio stream');
    }
    removeIfExists(absOut);
    fs.renameSync(tmpOut, absOut);
    return {
      ok: true,
      command,
      output: absOut,
      bytes: fs.statSync(absOut).size,
      duration: info.duration,
      audio: info.audios[0],
      bitRate: info.bitRate,
    };
  } catch (err) {
    removeIfExists(tmpOut);
    throw err;
  }
}

function extractAudio(opts) {
  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const streamIdx = Number.isInteger(opts.stream) ? opts.stream : 0;
  const info = probeMedia(input, opts.ffprobe);
  if (info.audios.length === 0) throw new Error(`No audio streams found in ${input}`);
  if (streamIdx < 0 || streamIdx >= info.audios.length) {
    throw new Error(`Audio stream index ${streamIdx} out of range (0..${info.audios.length - 1})`);
  }
  const res = runFfmpegAtomic('extract', output, () => [
    '-i', input,
    '-map', `0:a:${streamIdx}`,
    '-vn',
    '-map_metadata', '0',
    ...buildEncodeArgs(output, opts),
  ], opts);
  return {...res, input, stream: streamIdx};
}

function trimAudio(opts) {
  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const start = Number.isFinite(opts.start) ? opts.start : 0;
  let duration = Number.isFinite(opts.duration) ? opts.duration : null;
  if (duration == null && Number.isFinite(opts.end)) {
    if (opts.end <= start) throw new Error(`--end (${opts.end}) must be greater than --start (${start})`);
    duration = opts.end - start;
  }
  if (duration != null && duration <= 0) {
    throw new Error(`--duration (${duration}) must be positive`);
  }
  const sameExt = path.extname(input).toLowerCase() === path.extname(output).toLowerCase();
  const canCopy = sameExt && !opts.reencode && !opts.codec && !opts.sampleRate && !opts.channels;

  const res = runFfmpegAtomic('trim', output, () => {
    const args = [];
    if (start > 0) args.push('-ss', String(start));
    args.push('-i', input);
    if (duration != null) args.push('-t', String(duration));
    args.push('-map', '0:a:0', '-map_metadata', '0');
    if (canCopy) args.push('-c:a', 'copy');
    else args.push(...buildEncodeArgs(output, opts));
    return args;
  }, opts);
  return {...res, input, start, duration, copied: canCopy};
}

function convertAudio(opts) {
  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const res = runFfmpegAtomic('convert', output, () => [
    '-i', input,
    '-map', '0:a:0',
    '-map', '0:v?',
    '-c:v', 'copy',
    '-map_metadata', '0',
    ...buildEncodeArgs(output, opts),
  ], opts);
  return {...res, input};
}

function loudnormAudio(opts) {
  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const targetI = Number.isFinite(opts.i) ? opts.i : -16;
  const targetTp = Number.isFinite(opts.tp) ? opts.tp : -1.5;
  const targetLra = Number.isFinite(opts.lra) ? opts.lra : 11;
  const filter = `loudnorm=I=${targetI}:TP=${targetTp}:LRA=${targetLra}`;
  const res = runFfmpegAtomic('loudnorm', output, () => [
    '-i', input,
    '-map', '0:a:0',
    '-af', filter,
    '-map_metadata', '0',
    ...buildEncodeArgs(output, opts),
  ], opts);
  return {...res, input, filter};
}

function mixAudio(opts) {
  const voice = path.resolve(opts.voice);
  const bgm = path.resolve(opts.bgm);
  const output = path.resolve(opts.output);
  const voiceVol = Number.isFinite(opts.voiceVolume) ? opts.voiceVolume : 1.0;
  const bgmVol = Number.isFinite(opts.bgmVolume) ? opts.bgmVolume : 0.18;
  const mixDuration = ['first', 'shortest', 'longest'].includes(opts.mixDuration) ? opts.mixDuration : 'first';
  const fadeOut = Number.isFinite(opts.fadeOut) && opts.fadeOut > 0 ? opts.fadeOut : 0;

  let totalDur = null;
  if (fadeOut > 0) {
    const vi = probeMedia(voice, opts.ffprobe);
    const bi = probeMedia(bgm, opts.ffprobe);
    if (mixDuration === 'first') totalDur = vi.duration;
    else if (mixDuration === 'shortest') totalDur = Math.min(vi.duration, bi.duration);
    else totalDur = Math.max(vi.duration, bi.duration);
  }

  let filter = `[0:a]volume=${voiceVol}[v];[1:a]volume=${bgmVol}[b];[v][b]amix=inputs=2:duration=${mixDuration}:normalize=0`;
  if (fadeOut > 0 && totalDur && totalDur > fadeOut) {
    filter += `,afade=t=out:st=${(totalDur - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`;
  }
  filter += '[out]';

  const res = runFfmpegAtomic('mix', output, () => [
    '-i', voice,
    '-i', bgm,
    '-filter_complex', filter,
    '-map', '[out]',
    ...buildEncodeArgs(output, opts),
  ], opts);
  return {...res, voice, bgm, voiceVolume: voiceVol, bgmVolume: bgmVol, mixDuration, fadeOut};
}

function runAudioTool(rawOpts = {}) {
  const cmd = String(rawOpts.command || '').toLowerCase();
  const pos = Array.isArray(rawOpts.positional) ? rawOpts.positional : [];
  if (cmd === 'extract') {
    const input = rawOpts.input || pos[0];
    const output = rawOpts.output || pos[1];
    if (!input || !output) throw new Error('extract requires <input> <output>');
    return extractAudio({...rawOpts, input, output});
  }
  if (cmd === 'trim') {
    const input = rawOpts.input || pos[0];
    const output = rawOpts.output || pos[1];
    if (!input || !output) throw new Error('trim requires <input> <output>');
    return trimAudio({...rawOpts, input, output});
  }
  if (cmd === 'convert') {
    const input = rawOpts.input || pos[0];
    const output = rawOpts.output || pos[1];
    if (!input || !output) throw new Error('convert requires <input> <output>');
    return convertAudio({...rawOpts, input, output});
  }
  if (cmd === 'loudnorm') {
    const input = rawOpts.input || pos[0];
    const output = rawOpts.output || pos[1];
    if (!input || !output) throw new Error('loudnorm requires <input> <output>');
    return loudnormAudio({...rawOpts, input, output});
  }
  if (cmd === 'mix') {
    const voice = rawOpts.voice || pos[0];
    const bgm = rawOpts.bgm || pos[1];
    const output = rawOpts.output || pos[2];
    if (!voice || !bgm || !output) throw new Error('mix requires <voice> <bgm> <output>');
    return mixAudio({...rawOpts, voice, bgm, output});
  }
  throw new Error(`Unknown or missing command: ${cmd || '(none)'}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.command) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const result = runAudioTool(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else {
    console.log(`[OK]   ${result.command} -> ${result.output} [${result.audio.codec}, ${result.duration.toFixed(3)}s, ${result.audio.sampleRate}Hz, ${result.audio.channels}ch]`);
  }
}

module.exports = {
  runAudioTool,
  extractAudio,
  trimAudio,
  convertAudio,
  loudnormAudio,
  mixAudio,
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

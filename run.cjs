'use strict';
// Usage: node run.cjs input.json [--reuse]
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');

const FPS = 30;
const GAP = 10;
const MAX_VOICE = 60;
const ROOT = process.cwd();
const BUILD = path.join(ROOT, 'build');
const TEXT = path.join(BUILD, 'text');
const AUDIO = path.join(BUILD, 'audio');
const PUBLIC = path.join(BUILD, 'public');
const BUNDLE = path.join(BUILD, 'bundle');

const pad = (n) => String(n).padStart(4, '0');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {stdio: 'inherit', cwd: ROOT, ...opts});
  if (r.error) throw new Error(`Failed to run ${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} exited with code ${r.status}`);
}

function loadItems(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(data) || data.length === 0) throw new Error('Input must be a non-empty JSON array');
  const base = path.dirname(path.resolve(file));
  return data.map((it, i) => {
    const n = i + 1;
    if (!it || typeof it !== 'object') throw new Error(`Item ${n}: must be an object`);
    const title = typeof it.title === 'string' ? it.title.trim() : '';
    const voice = typeof it.voice === 'string' ? it.voice.trim() : '';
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
    return {title, voice, image};
  });
}

function probeSeconds(file) {
  const r = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    {encoding: 'utf8'},
  );
  if (r.error) throw new Error(`Failed to run ffprobe: ${r.error.message}`);
  const sec = parseFloat(String(r.stdout).trim());
  if (r.status !== 0 || !Number.isFinite(sec) || sec <= 0) throw new Error(`ffprobe failed for ${file}`);
  return sec;
}

function srtTime(frame) {
  const ms = Math.round((frame / FPS) * 1000);
  const p = (v, w = 2) => String(v).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

function resolvePython() {
  if (process.env.VOICE_PYTHON) return process.env.VOICE_PYTHON;
  const win = path.join('.venv', 'Scripts', 'python.exe');
  const nix = path.join('.venv', 'bin', 'python');
  return fs.existsSync(path.join(ROOT, win)) || !fs.existsSync(path.join(ROOT, nix)) ? win : nix;
}

function resetDir(dir) {
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
}

function requireFromCwd(name) {
  try {
    return require(require.resolve(name, {paths: [ROOT]}));
  } catch {
    throw new Error(`Cannot load ${name}; install it with: npm i remotion@4.0.545 @remotion/bundler@4.0.545 @remotion/renderer@4.0.545 react react-dom`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const reuse = args.includes('--reuse');
  const input = args.find((a) => !a.startsWith('--'));
  if (!input) throw new Error('Usage: node run.cjs input.json [--reuse]');

  const items = loadItems(input);
  fs.mkdirSync(BUILD, {recursive: true});

  // Always refresh text and public so stale segments never leak in.
  resetDir(TEXT);
  resetDir(PUBLIC);
  fs.rmSync(BUNDLE, {recursive: true, force: true});
  items.forEach((it, i) => fs.writeFileSync(path.join(TEXT, `${pad(i + 1)}.txt`), it.voice + '\n', 'utf8'));

  if (reuse) {
    if (!fs.existsSync(AUDIO)) throw new Error('--reuse: build/audio does not exist');
  } else {
    resetDir(AUDIO);
    run(resolvePython(), [
      'tts.py', '--input-dir', path.join('build', 'text'),
      '--out-dir', path.join('build', 'audio'), '--force', '--batch-size', '2',
    ]);
  }

  const expected = new Set(items.map((_, i) => `${pad(i + 1)}.wav`));
  const extra = fs.readdirSync(AUDIO).filter((f) => /\.wav$/i.test(f) && !expected.has(f));
  if (extra.length) {
    if (reuse) throw new Error(`--reuse: stale audio from a longer run found: ${extra.join(', ')}`);
    throw new Error(`Unexpected audio files: ${extra.join(', ')}`);
  }

  fs.mkdirSync(path.join(PUBLIC, 'audio'), {recursive: true});
  fs.mkdirSync(path.join(PUBLIC, 'images'), {recursive: true});
  let from = 0;
  const segments = items.map((it, i) => {
    const id = pad(i + 1);
    const wav = path.join(AUDIO, `${id}.wav`);
    if (!fs.existsSync(wav)) throw new Error(`Missing audio: ${path.relative(ROOT, wav)}`);
    const audioFrames = Math.ceil(probeSeconds(wav) * FPS - 1e-6);
    fs.copyFileSync(wav, path.join(PUBLIC, 'audio', `${id}.wav`));
    let image = null;
    if (it.image) {
      const name = `${id}${path.extname(it.image).toLowerCase()}`;
      fs.copyFileSync(it.image, path.join(PUBLIC, 'images', name));
      image = `images/${name}`;
    }
    const seg = {
      title: it.title, voice: it.voice, image, audio: `audio/${id}.wav`,
      from, audioFrames, durationInFrames: audioFrames + GAP,
    };
    from += seg.durationInFrames;
    return seg;
  });

  const srt = segments
    .map((s, i) => `${i + 1}\n${srtTime(s.from)} --> ${srtTime(s.from + s.audioFrames)}\n${s.voice}\n`)
    .join('\n');
  fs.writeFileSync(path.join(BUILD, 'captions.srt'), srt, 'utf8');

  const {bundle} = requireFromCwd('@remotion/bundler');
  const {renderMedia, selectComposition} = requireFromCwd('@remotion/renderer');
  const serveUrl = await bundle({
    entryPoint: path.join(ROOT, 'video.jsx'),
    publicDir: PUBLIC,
    outDir: BUNDLE,
  });
  const inputProps = {segments};
  const composition = await selectComposition({serveUrl, id: 'Main', inputProps});
  const out = path.join(BUILD, 'video.mp4');
  fs.rmSync(out, {force: true});
  await renderMedia({
    composition, serveUrl, codec: 'h264', outputLocation: out, inputProps,
    onProgress: ({progress}) => process.stdout.write(`\rrender ${(progress * 100).toFixed(0)}%`),
  });
  process.stdout.write('\n');
  if (!fs.existsSync(out)) throw new Error('Render produced no output');
  console.log(`Done: ${path.relative(ROOT, out)}, ${path.join('build', 'captions.srt')}`);
}

main().catch((e) => {
  console.error(`Error: ${e && e.message ? e.message : e}`);
  process.exit(1);
});

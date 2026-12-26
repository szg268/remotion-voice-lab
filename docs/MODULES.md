# 模块手册（Modules）

所有模块均支持从任意工作目录调用、通过 `--json` 输出纯 JSON（日志走 `stderr`），并可被 Node.js 直接 `require()`。

---

## 1. `scripts/check_env.cjs` — 环境巡检

检查运行时、GPU、`.venv`、模型、`NVEncC64`、`ncmdump`、Adobe 应用以及 `git`（若不在 `PATH` 中会自动探测 GitHub Desktop 内置 `git.exe` 并标记 `warn`）。

```powershell
node scripts/check_env.cjs
node scripts/check_env.cjs --json
```

- **Node API**：`const {checkEnv} = require('./scripts/check_env.cjs')`
- **JSON 输出**：`{root, checkedAt, items: [{category, name, status, detail, required}]}`

---

## 2. `scripts/probe_media.cjs` — 通用媒体探测

探测单个或多个视频/音频/图片文件或目录（基于 `ffprobe`）。

```powershell
node scripts/probe_media.cjs input.mp4
node scripts/probe_media.cjs media_dir --recursive --json
```

- **参数**：`<file-or-dir>...`、`--recursive` / `-r`、`--ffprobe <path>`、`--json`
- **Node API**：`const {probeTargets, probeFile, parseArgs} = require('./scripts/probe_media.cjs')`
- **JSON 输出**：`{ok, count, failedCount, items: [{ok, path, type, format, size, duration, bitRate, video, audios, audioCount, subtitles, tags}]}`
  - `video` 含 `codec, width, height, pixFmt, is10Bit, fps, nbFrames, colorPrimaries, colorTransfer, colorSpace, isHdr`

---

## 3. `scripts/ncm_to_mp3.cjs` — NCM 转 MP3

调用 `ncmdump` v2.0.1 解密 `.ncm`（绝不传 `-m`，始终保留源文件）。若解密出 FLAC 且未指定 `--keep-lossless`，自动用 FFmpeg 转为 MP3 并保留封面与 ID3 标签。

```powershell
# 单文件指定输出路径
node scripts/ncm_to_mp3.cjs song.ncm --out D:\out\song.mp3 --overwrite --json

# 批量目录转换
node scripts/ncm_to_mp3.cjs D:\ncm_dir --out-dir D:\mp3_out --recursive --bitrate 320k
```

- **参数**：`<file-or-dir>...`、`--out <file>`（仅单文件模式）、`--out-dir <dir>`、`--recursive` / `-r`、`--bitrate 320k`、`--keep-lossless`、`--overwrite`、`--ncmdump <path>`、`--ffmpeg <path>`、`--ffprobe <path>`、`--json`
- **Node API**：`const {convertNcm, convertOne, collectNcmFiles, resolveNcmdump, parseArgs} = require('./scripts/ncm_to_mp3.cjs')`
- **JSON 输出**：`{ok, total, okCount, skippedCount, failedCount, results: [{input, output, status, sourceFormat, transcoded, bytes, info}]}`

---

## 3.5. `scripts/separate_audio.cjs` — 二轨人声 / 伴奏分离

调用独立虚拟环境 `tools/audio-separator/.venv` 中的 `audio-separator` 与 `models/audio-separator/` 下的 `mel_band_roformer_kim_ft_unwa.ckpt` 模型，输出干净的伴奏与/或人声（支持 `mp3`、`wav`、`flac`；MP3 默认 320k 并尝试保留原曲 ID3 标签与封面）。

```powershell
# 仅提取纯伴奏 (instrumental)
node scripts/separate_audio.cjs song.mp3 --out-dir D:\out --stems instrumental --format mp3 --bitrate 320k --json

# 批量目录分离双轨（伴奏 + 人声）
node scripts/separate_audio.cjs D:\songs --out-dir D:\stems --stems both --format wav --json
```

- **参数**：`<file-or-dir>...`、`--out-dir <dir>`、`--stems instrumental|vocals|both`、`--format mp3|wav|flac`、`--bitrate 320k`、`--model <filename>`、`--model-dir <dir>`、`--separator <path>`、`--ffmpeg <path>`、`--ffprobe <path>`、`--recursive` / `-r`、`--overwrite`、`--json`
- **Node API**：`const {separateAudio, separateOne, collectAudioFiles, resolveSeparator, DEFAULT_MODEL, parseArgs} = require('./scripts/separate_audio.cjs')`
- **JSON 输出**：`{ok, total, okCount, skippedCount, failedCount, separator, model, modelDir, results: [{input, status, model, format, stems, outputs}]}`

---

## 4. `scripts/audio_tool.cjs` — 音频原子处理

基于 FFmpeg 的独立音频工具，所有子命令均先写临时文件并通过 `ffprobe` 校验。

```powershell
# 从视频提取音轨
node scripts/audio_tool.cjs extract input.mp4 out.wav --stream 0 --json

# 裁剪（同格式默认流拷贝；加 --reencode 强制重编码）
node scripts/audio_tool.cjs trim input.wav cut.wav --start 1.0 --duration 3.5 --json

# 格式/采样率/声道转换
node scripts/audio_tool.cjs convert input.wav out.mp3 --sample-rate 48000 --channels 2 --bitrate 320k

# 响度标准化 (EBU R128)
node scripts/audio_tool.cjs loudnorm input.wav norm.wav --i -16 --tp -1.5 --lra 11

# 人声 + BGM 混音
node scripts/audio_tool.cjs mix voice.wav bgm.mp3 mixed.mp3 --voice-volume 1.0 --bgm-volume 0.15 --duration first --fade-out 1.5 --json
```

- **通用参数**：`--ffmpeg <path>`、`--ffprobe <path>`、`--overwrite`、`--json`
- **Node API**：`const {runAudioTool, extractAudio, trimAudio, convertAudio, loudnormAudio, mixAudio, parseArgs} = require('./scripts/audio_tool.cjs')`
- **JSON 输出**：`{ok, command, output, bytes, duration, audio, bitRate, ...}`

---

## 5. `scripts/tts_cli.cjs` & `tts.py` — 语音合成与音色克隆

默认使用本机 `Qwen3-TTS-12Hz-1.7B-CustomVoice`（默认音色 `Serena`）。传入 `--voice-prompt`、`--ref-audio`、`--character` 或 `--extract-voice` 时自动切换到 `Qwen3-TTS-12Hz-1.7B-Base`，支持提取可复用的 `.pt` 音色权重并做跨语言克隆合成（原 `CustomVoice` 路径完全兼容）。`tts_cli.cjs` 会自动注入 `PYTHONUTF8=1` 并通过临时 `--report` 文件提取纯净 JSON，完全屏蔽 `sox`/`flash-attn` 控制台警告。

```powershell
# 单句直接合成 WAV (CustomVoice)
node scripts/tts_cli.cjs --text "你好，世界。" --out D:\out\hello.wav --speaker Serena --json

# 提取可复用音色权重 (.pt, Base；建议标注 --ref-language 以支持跨语言自动回退 x_vector_only)
node scripts/tts_cli.cjs --extract-voice --ref-audio ref.wav --ref-text-file ref.txt --ref-language Japanese --voice-prompt voice.pt --json

# 使用提取好的 .pt 权重或角色目录合成 (Base；目标语言与 ref_language 不同时自动启用 x_vector_only)
node scripts/tts_cli.cjs --text "你好，世界。" --out D:\out\clone.wav --voice-prompt voice.pt --language Chinese --json
node scripts/tts_cli.cjs --text "こんにちは。" --out D:\out\clone_ja.wav --character D:\characters\demo --language Japanese --json

# 多语种混合（中英混读）：整句直传 --language Auto（自动保留 ICL + non_streaming_mode=True），可选 48kHz 重采样
node scripts/tts_cli.cjs --text "这次我们用 Qwen3-TTS 和 Remotion 测试中英无缝混读。" --out D:\out\clone_mix.wav --voice-prompt voice.pt --language Auto --sample-rate 48000 --json

# 若因台词停顿必须切分跨语言短段，显式传 --keep-icl 以保持同棚音色
node scripts/tts_cli.cjs --text "Hello world." --out D:\out\span_en.wav --voice-prompt voice.pt --language English --keep-icl --json

# 从分镜 JSON 批量合成
node scripts/tts_cli.cjs --storyboard story.json --out-dir D:\work\audio --batch-size 2 --force --json

# 从编号文本目录 (0001.txt ...) 批量合成
node scripts/tts_cli.cjs --input-dir D:\work\text --out-dir D:\work\audio --pages 1-3 --json

# 也可直接调用 Python 入口
.\.venv\Scripts\python.exe tts.py --text "测试" --out test.wav --json
```

- **参数**：四选一（`--text` + `--out` / `--extract-voice` + `--ref-audio` + `--voice-prompt` / `--storyboard` + `--out-dir` / `--input-dir` + `--out-dir`）；可选 `--text-dir`、`--speaker`、`--voice-prompt`、`--ref-audio`、`--ref-text`、`--ref-text-file`、`--ref-language`、`--x-vector-only`、`--keep-icl`、`--non-streaming` / `--streaming`、`--character`、`--language`（支持大小写无关规范化，如 `auto` → `Auto`）、`--sample-rate`、`--instruct`、`--atempo`、`--batch-size`、`--pages`、`--force`、`--pronounce`、`--model-dir`、`--python`、`--json`
- **Node API**：`const {synthesize, resolvePython, parseArgs} = require('./scripts/tts_cli.cjs')`
- **JSON 输出**：
  - 单句：`{ok, mode: "single", output, duration_sec, sample_rate, speaker, language, non_streaming_mode, text, prepared_text, atempo, elapsed_sec, voice_mode, keep_icl?, ...}`
  - 批量：`{ok, mode: "batch", out_dir, pages, speech_total_sec, gap_sec, estimated_total_sec, limit_sec, within_limit, language, non_streaming_mode, sample_rate, atempo, voice_mode, keep_icl?, ...}`
  - 提取权重：`{ok, mode: "extract_voice", voice_prompt, ref_audio, ref_text, ref_language, x_vector_only_mode, icl_mode, model_dir, spk_embedding_shape, ref_code_shape, elapsed_sec}`

### 多语种混合（中英混读）最佳实践

- **为什么不能把混读句拆成「中文 ICL + 英文 x_vector_only」拼接？**
  1. **换棚跳变**：中文保留 `ref_code`（ICL，带棚录质感与声学空间），英文切到 `x_vector_only` 会丢失声学上下文，听感像切进另一间录音室。
  2. **孤词报词语调**：把缩写词（如 `API`、`SDK`）、英文人名等单独抽出合成会失去整句韵律连贯性。
  3. **短尾字幻觉**：拆出的孤立单字（如句末「了。」）容易触发重复或卡顿。
- **推荐默认策略**：**整句单次调用 `--language Auto` + Base `voice.pt`**。此时 `tts.py` 会自动保留 ICL 模式（不回退 `x_vector_only`），并默认开启 `non_streaming_mode=True`（整句前瞻韵律更连贯），中英切换零拼接、无音色跳变。需要直接对接剪辑软件时可加 `--sample-rate 48000`；`character.json` 也支持 `keep_icl` 与 `non_streaming` 布尔字段。
- **什么时候用 `--keep-icl`？** 当剧本要求在某两个外语词之间插入明确的长停顿而不得不分段合成时，给跨语言短段显式加 `--keep-icl`，使全部片段保持同一棚录 ICL 质感（注意：仍应避免切出孤立单字片段）。
- **纯跨语言单语合成**：如用日文参考音色生成纯中文句子并显式传 `--language Chinese`（且不加 `--keep-icl`），仍会自动回退 `x_vector_only_mode`，完全向后兼容。

---

## 6. `scripts/make_srt.cjs` — 时间轴与外挂 SRT 生成

读取分镜 JSON（`title`、`voice`、可选 `image`、可选 `subtitle`）与对应 `0001.wav`... 音频目录，计算精确帧时间轴，输出外挂 `.srt` 及可选 `timeline.json`（供 `render_video.cjs` 或其他剪辑工具消费）。

```powershell
node scripts/make_srt.cjs story.json --audio-dir D:\work\audio --srt D:\out\captions.srt --manifest D:\work\timeline.json --fps 30 --gap 10 --json
```

- **参数**：`<story.json>`、`--audio-dir <dir>`、`--srt <file>`、`--manifest <file>`、`--fps 30`、`--gap 10`、`--ffprobe <path>`、`--json`
- **Node API**：`const {buildTimelineAndSrt, loadStoryboard, formatSrt, srtTime, parseArgs} = require('./scripts/make_srt.cjs')`
- **JSON 输出**：`{ok, manifestPath, version: 1, fps, gapFrames, totalFrames, durationSec, sourceStoryboard, audioDir, srt, segments}`

---

## 7. `scripts/render_video.cjs` — 独立视频渲染

只负责调用 Remotion 渲染 `video.jsx`，**不触发 TTS**。默认 `burnSubtitles = false`（无硬字幕）。未传 `--work-dir` 时使用系统临时目录并在完成后自动清理。

```powershell
# 从 timeline.json 渲染
node scripts/render_video.cjs D:\work\timeline.json --out D:\out\video.mp4 --json

# 从分镜 JSON + 已有音频目录直接渲染
node scripts/render_video.cjs --storyboard story.json --audio-dir D:\work\audio --out D:\out\video.mp4 --srt D:\out\video.srt --json

# 明确需要硬字幕时开启烧录
node scripts/render_video.cjs D:\work\timeline.json --out D:\out\burned.mp4 --burn-subtitles
```

- **参数**：`<timeline.json>` 或 `--storyboard <story.json> --audio-dir <dir>`、`--out <video.mp4>`、`--srt <out.srt>`、`--work-dir <dir>`、`--burn-subtitles`、`--codec h264`、`--fps 30`、`--gap 10`、`--ffprobe <path>`、`--json`
- **Node API**：`const {renderVideo, parseArgs} = require('./scripts/render_video.cjs')`
- **JSON 输出**：`{ok, video, srt, burnSubtitles, codec, fps, totalFrames, durationSec, width, height, audioCount, bytes, segmentsCount}`

---

## 8. `scripts/enhance_video.cjs` — RTX 离线视频增强

基于 `tools/nvencc/NVEncC64.exe` 提供 RTX VSR 超分与 TrueHDR（HEVC 10-bit / BT.2020 / PQ / `bt2020nc`）。**严格不处理字幕**（不烧录、不向 NVEncC 传字幕参数）；加 `--copy-srt` 时仅在输出校验成功后原样复制源片同名 `.srt`。

```powershell
# 超分 + 原样复制同名外挂 .srt
node scripts/enhance_video.cjs in_540p.mp4 out_1080p.mp4 --mode upscale --width 1920 --height 1080 --vsr-quality 2 --copy-srt --json

# SDR 转 HDR10（已有 HDR 默认跳过）
node scripts/enhance_video.cjs in_1080p_sdr.mp4 out_1080p_hdr.mp4 --mode hdr --json

# 失败自动回退并保留 SDR 原片
node scripts/enhance_video.cjs in.mp4 out.mp4 --mode hdr --fallback-sdr --json
```

- **参数**：`<input> <output>`、`--mode upscale|hdr|both`、`--width <W>`、`--height <H>`、`--vsr-quality 1..4`、`--codec hevc|av1|h264`、`--nvencc <path>`、`--ffprobe <path>`、`--copy-srt`、`--fallback-sdr`、`--force`、`--json`
- **Node API**：`const {enhanceVideo, probeMedia, resolveNvenc, parseArgs} = require('./scripts/enhance_video.cjs')`
- **JSON 输出**：`{ok, fallback, mode, nvencc, input, output, bytes, source, result, subtitles: {policy: "external-srt-untouched", sourceSrt, copiedSrt}}`

---

## 9. `run.cjs` — 轻量组合入口

串联 `tts_cli.cjs` → `make_srt.cjs` → `render_video.cjs`，保持旧用法兼容。

```powershell
node run.cjs example.json
node run.cjs D:\work\story.json --out D:\out\final.mp4 --srt D:\out\final.srt --work-dir D:\tmp\job1 --reuse --json
```

- **参数**：`<input.json>`、`--out-dir`、`--out`、`--srt`、`--work-dir`、`--burn-subtitles`、`--reuse`、`--speaker`、`--voice-prompt`、`--character`、`--language`、`--x-vector-only`、`--keep-icl`、`--sample-rate`、`--batch-size`、`--model-dir`、`--python`、`--ffprobe`、`--json`
- **Node API**：`const {runPipeline, loadItems, parseArgs} = require('./run.cjs')`

---

## 环境变量速查

| 变量名 | 默认值 | 对应参数 | 适用模块 |
| --- | --- | --- | --- |
| `VOICE_SPEAKER` | `Serena` | `--speaker` | `tts_cli.cjs`、`tts.py`、`run.cjs` |
| `VOICE_BATCH_SIZE` | `2`（`tts.py` 直调默认 `4`） | `--batch-size` | `tts_cli.cjs`、`run.cjs` |
| `VOICE_PYTHON` | `.venv/Scripts/python.exe` | `--python` | `tts_cli.cjs`、`run.cjs` |
| `FFMPEG_BIN` | `ffmpeg`（PATH） | `--ffmpeg` | `ncm_to_mp3.cjs`、`audio_tool.cjs` |
| `FFPROBE_BIN` | `ffprobe`（PATH） | `--ffprobe` | 所有探测/校验模块 |
| `NVENCC_BIN` | `tools/nvencc/NVEncC64.exe` | `--nvencc` | `enhance_video.cjs` |
| `NCMDUMP_BIN` | `tools/ncmdump/ncmdump.exe` | `--ncmdump` | `ncm_to_mp3.cjs` |

> `scripts/lib/cli.cjs` 为内部共享工具模块，封装路径解析、二进制查找、`probeMedia` 统一结构、原子写入与日志分流（零第三方依赖）。

---

## Node 模块调用与独立串联示例

```js
const {convertNcm} = require('./scripts/ncm_to_mp3.cjs');
const {synthesize} = require('./scripts/tts_cli.cjs');
const {buildTimelineAndSrt} = require('./scripts/make_srt.cjs');
const {renderVideo} = require('./scripts/render_video.cjs');
const {enhanceVideo} = require('./scripts/enhance_video.cjs');

async function main() {
  // 1) 按需把 NCM 转成 MP3（保留源 .ncm）
  convertNcm({inputs: ['D:/music/bgm.ncm'], out: 'D:/work/bgm.mp3', overwrite: true});

  // 2) 批量生成旁白 WAV（也可只用 text + out 单句直出）
  synthesize({storyboard: 'D:/work/story.json', outDir: 'D:/work/audio', force: true, json: true});

  // 3) 计算时间轴并生成外挂 .srt
  const tl = buildTimelineAndSrt({
    storyboard: 'D:/work/story.json',
    audioDir: 'D:/work/audio',
    srt: 'D:/out/video.srt',
    manifest: 'D:/work/timeline.json',
  });

  // 4) 独立渲染 SDR 视频（默认不烧录字幕）
  const rendered = await renderVideo({timelineObj: tl, out: 'D:/out/video.mp4', json: true});

  // 5) 可选 RTX TrueHDR 后处理（不触碰字幕，原样复制同名 .srt）
  enhanceVideo({
    input: rendered.video,
    output: 'D:/out/video_hdr.mp4',
    mode: 'hdr',
    copySrt: true,
    fallbackSdr: true,
    json: true,
  });
}

main();
```

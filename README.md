# Remotion Voice Lab

面向 Windows + NVIDIA 显卡的 **本地多媒体原子工具包（CLI + Node 模块）**。每个模块都可以被单独调用（支持任意工作目录、自定义输入输出路径、纯 JSON 输出、`require()` 复用），也提供 `run.cjs` 轻量组合入口把分镜稿一步做成带外挂 `.srt` 的讲解视频。

> **文档导航** · [架构说明](docs/ARCHITECTURE.md) · [模块手册](docs/MODULES.md) · [Agent 接入指南](AGENTS.md) · [演进方案与实测记录](MEDIA_PLAN.md)

## 核心原则

- **工具包优先，模块解耦**：探测、音频处理、NCM 转码、TTS、时间轴/SRT、Remotion 渲染、RTX 增强各自独立，通过普通文件交接。
- **外挂 `.srt` 字幕默认化**：渲染默认不烧录字幕（`burnSubtitles=false`），增强过程严格不处理字幕（可选 `--copy-srt` 原样复制同名 `.srt`）。
- **外部调用友好**：所有入口支持 `--json`（日志走 `stderr`、`stdout` 仅输出单个 JSON 对象）、`cwd` 无关路径解析与外部工具路径覆盖。

## 模块总览

| npm script | 模块 | 作用 |
| --- | --- | --- |
| `npm run check` | `scripts/check_env.cjs` | 环境、GPU、工具、模型、Adobe 与 Git 检测 |
| `npm run probe` | `scripts/probe_media.cjs` | 探测视频/音频/图片元数据（含 HDR 标记） |
| `npm run ncm2mp3` | `scripts/ncm_to_mp3.cjs` | `.ncm` 解密转 `.mp3`（保留源文件与标签） |
| `npm run separate` | `scripts/separate_audio.cjs` | 二轨人声 / 伴奏分离（Mel-Band RoFormer，独立环境） |
| `npm run audio` | `scripts/audio_tool.cjs` | `extract` / `trim` / `convert` / `loudnorm` / `mix` |
| `npm run tts` | `scripts/tts_cli.cjs` / `tts.py` | 单句（`--text`）或批量（`--storyboard` / `--input-dir`）配音 |
| `npm run srt` | `scripts/make_srt.cjs` | 分镜 + WAV → 外挂 `.srt` + `timeline.json` |
| `npm run render` | `scripts/render_video.cjs` | `timeline.json`（或分镜 + WAV）→ `.mp4`（默认无硬字幕） |
| `npm run enhance` | `scripts/enhance_video.cjs` | RTX VSR 超分 / TrueHDR 10-bit / `--fallback-sdr` 回退 |
| `npm run demo` | `run.cjs` | 轻量组合入口：`tts_cli` → `make_srt` → `render_video` |

完整参数与 Node API 见 [docs/MODULES.md](docs/MODULES.md)。

## 第一次准备

需要支持 BF16 的 NVIDIA 显卡、Node.js 24、npm、uv、FFmpeg 和 ffprobe。

```powershell
git clone https://github.com/szg268/remotion-voice-lab.git
cd remotion-voice-lab
.\setup.ps1 -DownloadModel -DownloadBaseModel -DownloadTools -DownloadSeparator
npm run check
```

已有 `models/Qwen3-TTS-12Hz-1.7B-CustomVoice/` 时可去掉 `-DownloadModel`；已有 `node_modules` 时脚本会自动跳过 `npm install` 以保护共享依赖。`-DownloadBaseModel` 会拉取 `Qwen3-TTS-12Hz-1.7B-Base` 至 `models/`；`-DownloadTools` 会按需拉取 `ncmdump` v2.0.1 和 `NVEncC` 9.44 到 `tools/`；`-DownloadSeparator` 会在隔离目录 `tools/audio-separator/.venv` 中安装 `audio-separator` 0.49.2 并下载 `mel_band_roformer_kim_ft_unwa.ckpt` 至 `models/audio-separator/`。

## 常用独立调用示例

```powershell
# 1. 环境检查
npm run check

# 2. NCM 转 MP3（单文件自定义输出路径）
node scripts/ncm_to_mp3.cjs D:\music\song.ncm --out D:\out\song.mp3 --overwrite --json

# 2.5. 二轨人声 / 伴奏分离（Mel-Band RoFormer，独立环境）
node scripts/separate_audio.cjs D:\music\song.mp3 --out-dir D:\out --stems instrumental --format mp3 --bitrate 320k --json

# 3. 音频裁剪与混音
node scripts/audio_tool.cjs mix voice.wav bgm.mp3 mixed.mp3 --bgm-volume 0.15 --fade-out 1.5 --json

# 4. 单句 TTS 配音（CustomVoice，不经过 Remotion）
node scripts/tts_cli.cjs --text "你好，欢迎回来。" --out D:\out\hello.wav --json

# 4.5. 提取可复用 Base 音色权重 (.pt) 并做跨语言克隆（自动切换 x_vector_only）
node scripts/tts_cli.cjs --extract-voice --ref-audio ref.wav --ref-text-file ref.txt --ref-language Japanese --voice-prompt voice.pt --json
node scripts/tts_cli.cjs --text "你好，世界。" --out D:\out\clone_zh.wav --voice-prompt voice.pt --language Chinese --json
node scripts/tts_cli.cjs --text "こんにちは。" --out D:\out\clone_ja.wav --character D:\characters\demo --language Japanese --json
node scripts/tts_cli.cjs --text "这次我们用 Qwen3-TTS 和 Remotion 测试中英无缝混读。" --out D:\out\clone_mix.wav --voice-prompt voice.pt --language Auto --sample-rate 48000 --json

# 5. 生成外挂 SRT 与时间轴清单
node scripts/make_srt.cjs story.json --audio-dir D:\work\audio --srt D:\out\captions.srt --manifest D:\work\timeline.json --json

# 6. 独立渲染视频（默认无硬字幕；需要硬字幕加 --burn-subtitles）
node scripts/render_video.cjs D:\work\timeline.json --out D:\out\video.mp4 --json

# 7. RTX 离线超分 / TrueHDR（不触碰字幕，加 --copy-srt 原样复制）
node scripts/enhance_video.cjs in_540p.mp4 out_1080p.mp4 --mode upscale --width 1920 --height 1080 --copy-srt --json
node scripts/enhance_video.cjs in_1080p_sdr.mp4 out_1080p_hdr.mp4 --mode hdr --fallback-sdr --json

# 8. 一步组合（向后兼容旧用法，默认输出至 build/）
node run.cjs example.json
```

## 常见问题与排查

- **显存不足**：先关闭其他占用显存的应用，再在 `tts_cli.cjs` 或 `run.cjs` 中加 `--batch-size 1`（或设置 `VOICE_BATCH_SIZE=1`）。
- **读音微调**：在仓库根目录新建 `pronounce.json`，例如 `{"replacements":[["重庆","虫庆"]]}`，仅替换朗读文本，字幕保留原文。
- **SoX / flash-attn 警告**：缺失时不影响合成与渲染；使用 `tts_cli.cjs --json` 时警告会被自动隔离到 `stderr`。
- **字幕策略**：默认只输出外挂 `.srt`（`burnSubtitles=false`），增强脚本绝不处理字幕；如需硬字幕请在 `render_video.cjs` 或 `run.cjs` 中显式传 `--burn-subtitles`。
- **Git 命令行工具**：若仅安装了 GitHub Desktop 而未安装命令行版 Git，`npm run check` 会标记 `[WARN]` 并提示内置路径；建议另行执行 `winget install --id Git.Git -e` 以便命令行与 Agent 稳定调用。

## 授权

本仓库代码采用 MIT 许可。模型、Remotion、ncmdump、NVEncC 和其他第三方依赖适用各自的许可，请在使用前查看 [模型说明](https://modelscope.cn/models/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) 和 [Remotion 许可](https://www.remotion.dev/license)。仓库不含模型权重、外部二进制、个人素材和成片。

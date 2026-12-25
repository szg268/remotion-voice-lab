# 架构说明（Architecture）

Remotion Voice Lab 的定位是 **本地多媒体原子工具包（CLI + Node 模块）**，而不是强耦合的单体工作流。每个模块职责单一、通过普通文件交接，既可以单独被用户或外部程序调用，也可以按需组合。

## 目录结构

```text
remotion-voice-lab/
├── AGENTS.md                 # AI Agent / 自动化工具接入指南
├── README.md                 # 快速上手与模块总览
├── MEDIA_PLAN.md             # 后续演进方案与工作站实测记录
├── docs/
│   ├── ARCHITECTURE.md       # 本文档：定位、分层与统一契约
│   └── MODULES.md            # 每个模块的 CLI、示例、JSON 输出与 API
├── scripts/
│   ├── lib/cli.cjs           # 零依赖共享工具（路径解析、ffprobe、原子写入、日志）
│   ├── check_env.cjs         # 环境与工具巡检
│   ├── probe_media.cjs       # 通用媒体探测（视频/音频/图片）
│   ├── audio_tool.cjs        # 音频原子处理（extract/trim/convert/loudnorm/mix）
│   ├── ncm_to_mp3.cjs        # NCM 解密与转码（ncmdump v2.0.1 + FFmpeg）
│   ├── separate_audio.cjs    # 二轨人声/伴奏分离（audio-separator + Mel-Band RoFormer）
│   ├── tts_cli.cjs           # TTS 与 Base 音色克隆 CLI/Node 封装（调用 tts.py）
│   ├── make_srt.cjs          # 分镜 + WAV → 外挂 SRT + timeline.json
│   ├── render_video.cjs      # timeline.json / 分镜+WAV → 视频（Remotion）
│   └── enhance_video.cjs     # RTX 离线超分 / TrueHDR / 失败回退（NVEncC）
├── run.cjs                   # 轻量组合入口（tts_cli → make_srt → render_video）
├── tts.py                    # Qwen3-TTS 推理脚本（CustomVoice + Base 克隆）
├── video.jsx                 # Remotion 画面组件（默认不烧录字幕）
├── setup.ps1                 # 环境安装（可选 -DownloadModel / -DownloadBaseModel / -DownloadTools / -DownloadSeparator）
├── tools/                    # 外部二进制与隔离工具环境（已 gitignore：ncmdump、nvencc、audio-separator）
├── models/                   # 本地模型权重（共享联接源，已 gitignore）
├── .venv/                    # Python 3.12 + PyTorch cu128（共享联接源）
└── node_modules/             # Node 依赖（共享联接源，严禁 npm ci）
```

## 数据流与解耦关系

```mermaid
flowchart LR
    NCM[".ncm"] --> ncm_to_mp3["ncm_to_mp3.cjs"]
    ncm_to_mp3 --> MP3[".mp3 / .flac"]
    MP3 --> separate_audio["separate_audio.cjs"]
    separate_audio --> STEMS["instrumental / vocals"]
    STEMS --> audio_tool["audio_tool.cjs"]
    MP3 --> audio_tool
    RAW["视频 / 音频"] --> audio_tool
    RAW --> probe_media["probe_media.cjs"]
    audio_tool --> WAV[".wav / .mp3"]

    STORY["story.json"] --> tts_cli["tts_cli.cjs / tts.py"]
    TEXT["单句文本"] --> tts_cli
    tts_cli --> WAV

    STORY --> make_srt["make_srt.cjs"]
    WAV --> make_srt
    make_srt --> SRT[".srt (外挂)"]
    make_srt --> TL["timeline.json"]

    TL --> render_video["render_video.cjs"]
    IMG["配图"] --> render_video
    render_video --> V_SDR["video.mp4 (无硬字幕)"]

    V_SDR --> enhance_video["enhance_video.cjs"]
    SRT -. "不参与增强 (可选 --copy-srt 原样复制)" .-> OUT_SRT[".srt"]
    enhance_video --> V_OUT["增强后 .mp4 (VSR / HDR10)"]
```

- `run.cjs` **不包含核心业务逻辑**，只依次调用 `tts_cli.cjs` → `make_srt.cjs` → `render_video.cjs`，保持与旧命令 `node run.cjs example.json` 完全兼容。
- 任意模块都可以跳过上下游单独使用（例如只用 `ncm_to_mp3.cjs` 转音频、只用 `tts_cli.cjs --text` 生成一句配音、只用 `enhance_video.cjs` 给 PR 导出片做超分或 TrueHDR）。

## 统一契约（CLI 与外部程序调用）

所有模块遵循同一套接口约定，方便 PowerShell、Python、Node 或其他 Agent 调用：

1. **任意工作目录（`cwd`）无关**：所有输入、输出、工作目录参数均按调用方的 `process.cwd()` 解析，不要求先 `cd` 到仓库根目录。
2. **显式输入输出路径**：支持 `--out` / `--out-dir` / `--srt` / `--manifest` / `--work-dir`，不强绑定 `build/`。
3. **严格 `--json` 输出模式**：传入 `--json` 后，所有进度信息与子进程输出（`tts.py`、`NVEncC64.exe`、`ffmpeg`、`remotion`）均重定向至 `stderr`，`stdout` **仅输出单个合法 JSON 对象**。
4. **可编程复用**：每个 `.cjs` 脚本都导出函数（`module.exports`），并通过 `if (require.main === module)` 保护 CLI 入口，`require()` 时不会产生副作用。
5. **外部工具路径覆盖**：可通过 CLI 参数或环境变量覆盖工具路径：
   - `--python` / `VOICE_PYTHON`
   - `--nvencc` / `NVENCC_BIN`
   - `--ncmdump` / `NCMDUMP_BIN`
   - `--separator` / `AUDIO_SEPARATOR_BIN`
   - `--ffmpeg` / `FFMPEG_BIN`
   - `--ffprobe` / `FFPROBE_BIN`
6. **原子写入与源文件保护**：生成新文件时先写临时文件（`*.tmp.*`），经 `ffprobe` 校验通过后再重命名覆盖目标；失败自动清理临时文件，**从不修改或删除输入源文件**。
7. **外挂 `.srt` 字幕策略**：
   - `video.jsx` / `render_video.cjs` / `run.cjs` 默认 `burnSubtitles = false`，成片画面不烧录字幕，仅输出独立 `.srt`（显式传 `--burn-subtitles` 才烧录）。
   - `enhance_video.cjs` 绝不向 `NVEncC64.exe` 传递或烧录字幕；仅在加 `--copy-srt` 时原样复制同名 `.srt`。
8. **GPU 串行**：`tts_cli.cjs`（Qwen3-TTS）与 `enhance_video.cjs`（NVEncC + RTX Video）默认串行执行，避免争用显存。

## 已实现 vs 规划中

| 能力域 | 当前状态 | 入口 |
| --- | --- | --- |
| 环境巡检 | 已实现 | `scripts/check_env.cjs` |
| 媒体探测 | 已实现 | `scripts/probe_media.cjs` |
| NCM 解密转码 | 已实现 | `scripts/ncm_to_mp3.cjs` |
| 音频处理（提取/裁剪/转码/响度/混音） | 已实现 | `scripts/audio_tool.cjs` |
| 中文/预设音色 TTS（单句 + 批量） | 已实现 | `scripts/tts_cli.cjs`、`tts.py` |
| 时间轴与外挂 SRT 生成 | 已实现 | `scripts/make_srt.cjs` |
| Remotion 视频渲染 | 已实现 | `scripts/render_video.cjs` |
| RTX 离线超分 / TrueHDR / 回退 | 已实现 | `scripts/enhance_video.cjs` |
| 二轨人声伴奏分离（audio-separator + Mel-Band RoFormer） | 已实现 | `scripts/separate_audio.cjs` |
| 角色克隆与多语言（Qwen3-TTS 1.7B Base） | 已实现 | `scripts/tts_cli.cjs`、`tts.py` |
| 视频分镜输入与 PS / PR 脚本封装 | 规划中 | 见 [MEDIA_PLAN.md](../MEDIA_PLAN.md) |

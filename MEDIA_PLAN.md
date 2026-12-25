# 本地多媒体创作工具包｜方案草案与接手清单

2026-12-24 · 基于 [7ad726e](https://github.com/szg268/remotion-voice-lab/tree/7ad726ee8e27585bc65919de6a41e22a502acc2b) · 设计与实测记录。当前可用命令见 [README](README.md)。

## 下次从这里开始

目标是让 Codex 或其他 Agent 把一句创意快速做成可修改的工程和成片。沿用本仓库，优先复用 Windows 工作站已有的软件和模型。各步骤可单独运行，通过普通文件交接，GPU 任务默认串行。用户可以随时在 PS 或 PR 中接手精修。

**第一件事是确认目标机已有的 RTX 工具能否离线导出。** 已于 2026-12-24 在本工作站完成 `NVEncC 9.44` 的独立 VSR、TrueHDR 与失败回退实测（见文末记录），可直接进入视频分镜接入或二轨分离验证阶段。

下次可以直接对 Agent 说：

> 先读 README.md 和 MEDIA_PLAN.md，对照目标电脑和仓库检查已装工具。先验证 RTX 离线增强，报告实际可用的功能和缺口，再按文末清单逐项实施。保护已有模型、角色素材和工程，完成一项就记录测试结果。

## 当前能跑什么

- **架构定位已落地为原子工具包**：核心能力拆分为可独立调用的 `scripts/*.cjs` 模块与 `tts.py`，共享 `scripts/lib/cli.cjs`；`run.cjs` 仅作轻量组合入口。详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/MODULES.md](docs/MODULES.md) 和 [AGENTS.md](AGENTS.md)。
- [setup.ps1](setup.ps1) 使用 Python 3.12、PyTorch cu128，默认下载 Qwen3-TTS-12Hz-1.7B-CustomVoice；新增可选 `-DownloadTools` 拉取 `ncmdump` v2.0.1 与 `NVEncC` 9.44。[依赖](requirements.txt)固定了 qwen-tts 0.1.1。
- [tts.py](tts.py) 与 `scripts/tts_cli.cjs` 支持 `--text` + `--out` 单句直出及批量模式；默认 Serena 和 Chinese，仍使用 CustomVoice。直接替换模型目录不足以切换到 Base。
- 当前分镜读取 title、voice、可选 image、可选 subtitle（默认同 voice），旁白每段限 60 字符。`scripts/make_srt.cjs` 生成外挂 `.srt` 与 `timeline.json`；`scripts/render_video.cjs` + [video.jsx](video.jsx) **默认不烧录字幕**（显式传 `--burn-subtitles` 才烧录），输出 1080p / 30 fps、H.264 + AAC。
- 已上线模块：`check_env.cjs`、`probe_media.cjs`、`ncm_to_mp3.cjs`、`audio_tool.cjs`、`tts_cli.cjs`、`make_srt.cjs`、`render_video.cjs`、`enhance_video.cjs`、`run.cjs`。全部支持任意 `cwd`、严格 `--json` 输出、外部二进制覆盖与 `module.exports` 复用。
- build 下的输出会在未指定自定义目录重跑 `run.cjs` 时重建。旧版 --reuse 按序号匹配 WAV，改台词、顺序或音色后不要复用。测试前保存旧成片。
- 本工作站已核实安装 NVIDIA RTX 5070 Ti（驱动 621.47）、Adobe Photoshop 2026、Adobe Premiere Pro 2025 与 GitHub Desktop `app-4.0.1`（内置 `git.exe`，不在 PATH 中）；`MPC-BE\MpcVideoRenderer\MpcVideoRenderer64.ax` 仅用于播放渲染，离线导出改由 `tools/nvencc/NVEncC64.exe` 提供。

## 模块分工

下表是拟议的 Skill 划分。每个 Skill 说明输入输出、示例、检查方法和失败处理，底层脚本可独立调用。以后由 AGENTS.md 提供入口。当前没有要求安装全部组件。

| Skill | 工作范围 | 首选实现 |
| --- | --- | --- |
| asset-management | 归档原件、识别格式、读取元数据、记录来源 | ffprobe、Mutagen；已接入 `ncmdump` v2.0.1 + `scripts/ncm_to_mp3.cjs` |
| audio-processing | 提取指定音轨、裁剪、转码、响度调整、混音 | FFmpeg |
| vocal-separation | 一次输出人声和伴奏 | 优先验证 UVR6 的 UVR_CLI.exe 与一个 Mel-Band RoFormer 二轨权重。CLI 不可用时再考虑 Audio Separator |
| voice-cloning | 角色库、多语言配音、试听 | Qwen3-TTS 1.7B Base，保留 CustomVoice 兼容旧稿 |
| photoshop | 分层、抠图、模板替换、导出透明 PNG | 验证 Windows 脚本调用、JSX 和已有动作，保留 PSD |
| remotion | 分镜、动画、图表、字幕及时间轴 | 延续现有工程，增加视频片段和可配置输出 |
| premiere | 剪辑、调色、转场、精修 | 重复操作优先验证 UXP。需要看画面时可用 Skydive 交互操作，保留 PR 工程 |
| video-enhancement | 素材超分、成片 HDR、硬件编码 | 已落地 `NVEncC 9.44` + 内置 NVIDIA RTX Video NGX DLL |

美术素材由 Agent 或用户提供。先不部署本地 FLUX、视频生成模型、LoRA 训练、常驻服务或自建 WebUI。暂不做多乐器分轨和多模型融合。Skydive 属于可选桌面能力，其他 Agent 可以只用脚本或交付文件。

## RTX 增强怎样接入

### 先做独立处理，再接入两个位置

1. **输入端**。用 ffprobe 读取分辨率、帧率、时长、音轨和色彩标记。只处理需要放大的低清片段，先裁出使用区间。按比例缩放，保留源文件。动画线稿先对比边缘光晕和连续帧闪烁。高清片段、透明图层和矢量文字默认跳过。当前分镜尚无视频入口，第一版可先将处理结果交给 PR。
2. **合成端**。为 run.cjs 增加视频路径校验、素材复制、起止帧和时长策略，在 video.jsx 中按段渲染。原片声音默认静音，避免与配音叠加。片段短于台词时先报告差额。原生动画按目标尺寸渲染，避免先把字幕栅格化再放大。
3. **输出端**。Remotion 的 renderMedia 完成且文件检查通过后，或 PR 导出 SDR 母版后，调用相同的增强脚本。保留 SDR，另存 HDR。需要二次编码时优先准备高质量中间文件。PR 还要精修时，把 HDR 转换推迟到最后一次导出。
4. **失败处理**。工具缺失、运行库不兼容、显存不足或输出校验失败时，保留 SDR 文件并明确报告哪项增强没完成。写入临时文件，验证后再改名。增强失败可单独重试，不重新配音或渲染。

### 工作站验证清单

- 记录 GPU 型号、驱动、NVEncC 路径与版本、可用编码器、NGX 运行库。区分播放器显示增强与可写入文件的离线增强。用短片实测，不能只看控制面板开关。
- VSR 从 `--vpp-resize algo=ngx-vsr,vsr-quality=2` 和明确的目标尺寸开始。按实际版本测试其他档位。首批试片只改变一个因素，便于看清收益。
- HDR 只处理已确认的 SDR。已有 HDR 跳过，色彩信息不明时先复核。候选为 `--vpp-ngx-truehdr` 配合 HEVC 10-bit、BT.2020 色域、BT.2020 非恒定亮度矩阵和 PQ 传递函数。仅写标签不能完成转换。
- 输出后检查分辨率、帧数或时长、音轨数量、口型同步、位深和色彩标记。用 HDR 设备检查字幕白、暗部和高光。默认分发 SDR。已经增强过的素材避免再次超分。

预设先做 standard（现有 SDR）和可选 hdr。后续再扩充 preview、enhanced、4k、4k-hdr。AV1 取决于显卡支持。具体命令以目标机版本为准。

## 音频和角色复用

从授权视频提取音轨，分离为 vocals.wav 和 instrumental.wav。要伴奏时直接导出，选普通二轨模型以尽量去掉和声。要角色时选一段干净、单人、无重叠对白的片段，先试听再入库。歌曲人声分离不能区分同时说话的角色，影视音效也可能残留。

每个角色保留 `characters/<id>/` 下的参考 WAV、对应原文、语言和配置。可按情绪分目录。优先手填短台词，批量处理确有需要再引入 faster-whisper。Base 使用 create_voice_clone_prompt 和 generate_voice_clone；特征可重建，缓存记录模型版本。缺转写时可试 x_vector_only_mode，先试听质量。

新稿显式选角色时走 Base，原稿保留 CustomVoice 默认路径。Base 不直接继承九个预设音色和原来的风格指令。中、英、日等语言逐段传递；字幕与朗读文本分开，调整外语标点、长度限制和换行。替换角色、参考音频、文本、语言、模型或读音规则时让对应缓存失效。

以下是**未来分镜示例**，当前入口不会执行新增字段：

```json
[
  {
    "title": "车站",
    "character": "narrator_a",
    "language": "Japanese",
    "voice": "雪が降っている。",
    "subtitle": "下雪了。",
    "video": "assets/station.mp4",
    "enhance": {"mode": "upscale", "target": "1080p"}
  }
]
```

## 实施顺序与验收

- [x] 盘点工作站，保存已有成片。用旧 example.json 跑通基线，记录实际版本和缺失项。
- [x] 独立测试 VSR、HDR 和失败回退。目标是同一段素材可由 Remotion 或 PR 共用，禁用增强时旧流程照常运行。
- [ ] 接入视频分镜和可选后处理。用带字幕的低清片段验证画面比例、音画同步和 SRT 时间。
- [x] 验证一个二轨模型。分别试听一段对白和一首授权歌曲，检查对白残留背景音和伴奏残留人声。
- [x] 加入 Base 和角色库。用同一角色试听中日双语，再用旧稿确认兼容。只改一段台词时只重算相关音频。
- [ ] 整理 PS、PR 的最小可复用操作，补齐 Skill、AGENTS.md 和环境检查入口。用一份小工程验证可手动接手。

长期素材、模型和缓存放在 build 之外，原件、角色录音、个人工程和本机路径不提交。仓库当前 .gitignore 使用白名单，新增脚本和 Skill 时逐项放行。后续把已实测命令写回 README，并在这里记录日期、版本和未解决的问题。

## 工作站实测记录 (2026-12-24)

### 硬件与软件基线

- **CPU / RAM / OS**：AMD Ryzen 7 9800X3D (8C/16T), 47941 MB RAM, Windows 11 x64 (26300)
- **GPU / 驱动**：NVIDIA GeForce RTX 5070 Ti (16303 MiB VRAM, PCIe5x16), 驱动 `621.47`
- **运行时**：Node `v24.22.3`, npm `11.19.1`, uv `0.13.14`, FFmpeg/ffprobe `9.0.2-full_build`
- **Python `.venv`**：Python `3.12.16`, `torch 2.11.0+cu128` (`cuda=true`, `bf16=true`), `qwen-tts 0.1.1`
- **模型**：已存在 `models/Qwen3-TTS-12Hz-1.7B-CustomVoice/`（未触碰共享目录联接）
- **Adobe**：Photoshop 2026 (`C:\Program Files\Adobe\Adobe Photoshop 2026\Photoshop.exe`)、Premiere Pro 2025 (`C:\Program Files\Adobe\Adobe Premiere Pro 2025\Adobe Premiere Pro.exe`)
- **备份**：运行基线前已将旧 `build/video.mp4` (1,019,196 B) 与 `build/captions.srt` (166 B) 备份至 `backups/baseline-2026-12-23/`

### `NVEncC 9.44` 功能检查与离线增强实测

- 路径：`tools/nvencc/NVEncC64.exe`（`NVEncC (x64) 9.44 (r4350)`, NVENC API v13.1, CUDA 11.8/13.5）
- `--check-features` 关键项：`nvml: yes`, `nvrtc: yes`, `nvvfx: yes`, `ngx: yes`, `nvof fruc: yes`, `libplacebo: yes`, `vmaf: yes`；编码支持 H.264/HEVC/AV1 10-bit depth；同目录自带 `NVEncNVSDKNGX.dll`、`nvngx_vsr.dll`、`nvngx_truehdr.dll`。
- 测试样片目录：`test_artifacts/rtx_test/`（保留源片与对照样片）
  - **基线成片 (`build/video.mp4`)**：Qwen3-TTS 合成 `0001.wav` (3.32s) + `0002.wav` (3.80s)，batch 耗时 20.6s；Remotion 渲染 1920x1080 / 30fps / H.264 + AAC / 234 帧 / 7.808s / 975,797 B。注：Remotion 自带的 `compositor-win32-x64-msvc/ffmpeg.exe` 在受限沙箱内会静默退出导致 EPIPE，正常桌面环境运行无问题。
  - **VSR 超分 (`src_540p_sdr.mp4` → `out_vsr_1080p.mp4`)**：`--vpp-resize algo=ngx-vsr,vsr-quality=2`（`strength 1.00`），960x540 → 1920x1080，H.264 `yuv420p`，234 帧，7.808s，1 音轨，947,326 B，耗时 6s（36.66 fps）。
  - **TrueHDR (`src_1080p_sdr.mp4` → `out_hdr_1080p.mp4`)**：`--vpp-ngx-truehdr`（`contrast: 125, saturation: 75, middleGray: 44, maxLuminance: 1000`），HEVC Main10 `yuv420p10le`，`bt2020` / `smpte2084` / `bt2020nc`，234 帧，7.808s，1 音轨，783,711 B，耗时 6s（36.56 fps）。
  - **失败回退 (`out_fallback_sdr.mp4`)**：指定不存在的 NVEncC 路径并加 `--fallback-sdr`，返回退出码 0、JSON `fallback: true` 并原样保留 SDR 文件（SHA256 与源片完全一致）。
- 待人工复核：使用 HDR 显示器目视检查 `out_hdr_1080p.mp4` 中的白字、暗部与高光观感，并按动画线稿对比 VSR 不同 `vsr-quality` 档位的光晕和闪烁。

### `ncmdump` v2.0.1 接入与实测

- 路径：`tools/ncmdump/ncmdump.exe`（附 `libncmdump.dll`），入口脚本 `scripts/ncm_to_mp3.cjs`（`npm run ncm2mp3`）。
- 实测（`test_artifacts/ncm_test/`）：以两份合成 2s 正弦波 `.ncm` 测试文件验证：
  - `sample_mp3.ncm` → `out/sample_mp3.mp3`（直出 MP3, 2.00s, 44100Hz, 2ch, 203kbps, ID3 标签完整）
  - `sample_flac.ncm` → `out/sample_flac.mp3`（FLAC→MP3 320k, 2.00s, 44100Hz, 2ch, 331kbps, ID3 标签完整）
  - 源 `.ncm` 文件均完整保留。
- 注：尚未用真实网易云客户端下载的 `.ncm` 样本测试。

### 外部调用、自定义路径与外挂 SRT 复测 (2026-12-24)

- **模块导出**：`run.cjs`、`scripts/enhance_video.cjs`、`scripts/ncm_to_mp3.cjs`、`scripts/check_env.cjs` 均已验证支持 `require()` 导出且不会误触发 CLI。
- **Git 检测**：`check_env.cjs` 已探测到 GitHub Desktop 内置 `git.exe`（`%LOCALAPPDATA%\GitHubDesktop\app-4.0.1\resources\app\git\cmd\git.exe`，不在 PATH 中，标记 `[WARN]`）。
- **`ncm_to_mp3.cjs` 外部 `cwd` + `--out` + `--json`**：从 scratch 目录转换 `sample_flac.ncm` 至 `test_artifacts/ncm_test/custom_single.mp3`，`stdout` 为纯 JSON（`ok: true`, `codec: mp3`, `duration: 2s`）。
- **`enhance_video.cjs` 外部 `cwd` + `--copy-srt` + `--json`**：从 scratch 目录将 `src_540p_sdr.mp4` 超分至 `test_artifacts/rtx_test/out_vsr_ext.mp4`（1920×1080），`stdout` 为纯 JSON（`subtitles.policy: "external-srt-untouched"`），并原样复制同名 `.srt`（SHA256 与源片完全一致）。
- **`run.cjs` 外部 `cwd` + 自定义 `--work-dir`/`--out`/`--srt` + `--json`**：从 scratch 目录渲染至 `test_artifacts/run_ext_test/custom_video.mp4` 与 `custom_sub.srt`，`stdout` 为纯 JSON（`ok: true`, `burnSubtitles: false`, 1920×1080 / 30fps / 234 帧 / 7.808s），且默认 `build/video.mp4` 未被改动。

### 工具包解耦与独立模块复测 (2026-12-24)

- **全模块导出**：`scripts/lib/cli.cjs`、`probe_media.cjs`、`ncm_to_mp3.cjs`、`audio_tool.cjs`、`tts_cli.cjs`、`make_srt.cjs`、`render_video.cjs`、`enhance_video.cjs`、`check_env.cjs`、`run.cjs` 全部通过 `require()` 导出验证。
- **外部 `cwd` + 纯 JSON 实测**（样片目录 `test_artifacts/toolkit_test/`）：
  - `probe_media.cjs`：识别 `out_hdr_1080p.mp4` 为 HDR（1920×1080, `isHdr: true`, 1 音轨）。
  - `audio_tool.cjs`：`extract`（7.81s）→ `trim`（2.00s）→ `loudnorm`（2.05s）→ `mix`（2.05s, MP3）全部通过。
  - `make_srt.cjs`：`example.json` + `build/audio` → `standalone.srt` + `timeline.json`（2 段, 234 帧, 7.8s）。
  - `tts_cli.cjs`（单句直出）：`--text "工具包单句配音测试。"` → `single_tts.wav`（1.554s, 24000Hz, `serena`, `stdout` 零警告纯 JSON）。
  - `render_video.cjs`：由 `timeline.json` 独立渲染 `rendered.mp4`（1920×1080, 234 帧, 7.808s, 1 音轨, `burnSubtitles: false`）。
  - `run.cjs` 组合入口回归：`composed.mp4` + `composed.srt`（234 帧, 7.8s, `burnSubtitles: false`），默认 `build/video.mp4` 未被改动。

> 实测完成后，临时测试产物 `test_artifacts/` 已清理（该目录在 `.gitignore` 中保持忽略）。

### Qwen3-TTS Base 音色权重提取与跨语言克隆实测 (2026-12-25)

- **模型**：已通过 ModelScope 下载 `Qwen/Qwen3-TTS-12Hz-1.7B-Base` 至 `models/Qwen3-TTS-12Hz-1.7B-Base/`（14 文件，`tts_model_type: "base"`），`check_env.cjs` 显示 `Qwen3-TTS Base: ok`、`Qwen3-TTS CustomVoice: ok`。
- **接口升级**：`tts.py`、`scripts/tts_cli.cjs` 与 `run.cjs` 新增 `--extract-voice`、`--voice-prompt`、`--ref-audio`、`--ref-text`/`--ref-text-file`、`--ref-language`、`--x-vector-only` 与 `--character`，保留原 `CustomVoice` 默认路径不变。`setup.ps1` 增加可选 `-DownloadBaseModel`。
- **跨语言发现与策略**：使用日语参考音频提取的 `.pt` 权重（`icl_mode=true`）合成同语种日语效果极佳；但在 ICL 模式下直接合成中文会把汉字按日语读音处理。启用 `--x-vector-only`（仅使用声纹嵌入）后中文自然清晰且保留原音色。现支持通过 `--ref-language`（同时写入 `.pt` 元数据）与 `character.json` 在目标语言与参考语言不同时**自动切换 `x_vector_only_mode=true`**，同语种合成继续保留 ICL 模式。
- **回归检查**：默认 `CustomVoice`（`serena`）单句合成正常通过，未向工具仓库写入任何个人音频或权重文件。

### 二轨人声/伴奏分离实测 (2026-12-25)

- **环境隔离**：在 `tools/audio-separator/.venv` 中独立安装 Python 3.12 + `torch 2.11.0+cu128` + `audio-separator 0.49.2` + `onnxruntime 1.32.0`（未修改主 `.venv`），并安装 `mutagen 1.48.1` 至主 `.venv`。
- **模型**：`models/audio-separator/mel_band_roformer_kim_ft_unwa.ckpt`（913 MB，附配置 YAML）。
- **模块**：新增 `scripts/separate_audio.cjs`（`npm run separate`），支持 `--stems instrumental|vocals|both`、`--format mp3|wav|flac`、自动识别 `(instrumental)` / `(no_vocals)` / `(other)` 音轨命名、原子写入与 ID3 标签/封面保留。
- **性能与验收**：RTX 5070 Ti 上约 1m06s~1m15s/首，导出 320kbps MP3 抽样试听人声剥离干净、伴奏清晰。

### 当前缺口

- 未安装：`UVR_CLI.exe`（已由独立环境 `audio-separator` + Mel-Band RoFormer 覆盖二轨分离需求）、PS/PR 自动化脚本与 Skill 文档。
- `node_modules`、`.venv`、`models/` 为本机共享目录联接源，继续严禁执行 `npm ci` 或清空。

## 上游参考

- [NVIDIA RTX Video SDK](https://developer.nvidia.com/rtx-video-sdk) · [NVEncC 参数表](https://github.com/rigaya/NVEnc/blob/master/NVEncC_Options.en.md)
- [UVR](https://github.com/Anjok07/ultimatevocalremovergui) · [Audio Separator](https://github.com/nomadkaraoke/python-audio-separator) · [Qwen TTS 0.1.1](https://pypi.org/project/qwen-tts/0.1.1/)
- [Photoshop 脚本](https://helpx.adobe.com/photoshop/desktop/automate-tasks/automation-settings-and-presets/automate-photoshop-with-scripts.html) · [Premiere UXP](https://developer.adobe.com/premiere/uxp/ppro-reference/) · [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)
- [ncmdump](https://github.com/taurusxin/ncmdump)

# AGENTS.md

本仓库是一个**本地多媒体原子工具包（CLI + Node 模块）**，面向 Windows + NVIDIA GPU 工作站。各模块应保持独立可调用、低耦合、通过文件交接。

## 模块速查

| 需求 | 优先调用 |
| --- | --- |
| 盘点本机工具 / GPU / 模型 | `node scripts/check_env.cjs --json` |
| 探测视频 / 音频 / 图片元数据 | `node scripts/probe_media.cjs <targets...> --json` |
| 网易云 `.ncm` 转 `.mp3`（保留源文件） | `node scripts/ncm_to_mp3.cjs <file-or-dir> --out/--out-dir ... --json` |
| 二轨人声 / 伴奏分离（Mel-Band RoFormer） | `node scripts/separate_audio.cjs <file-or-dir> --out-dir <dir> --stems instrumental\|vocals\|both --json` |
| 提取 / 裁剪 / 转码 / 响度 / 混音 | `node scripts/audio_tool.cjs <extract\|trim\|convert\|loudnorm\|mix> ... --json` |
| 单句或批量 TTS / Base 音色提取、克隆与中英混读 | `node scripts/tts_cli.cjs (--text ... --out ... \| --storyboard ... --out-dir ... \| --extract-voice --ref-audio ... --voice-prompt ...) [--language Auto] [--keep-icl] [--sample-rate 48000] --json` |
| 生成外挂 `.srt` 与 `timeline.json` | `node scripts/make_srt.cjs <story.json> --audio-dir <dir> --srt <file> --manifest <file> --json` |
| 渲染 Remotion 视频（默认无硬字幕） | `node scripts/render_video.cjs <timeline.json> --out <video.mp4> --json` |
| RTX 离线超分 / TrueHDR / 失败回退 | `node scripts/enhance_video.cjs <input> <output> --mode upscale\|hdr\|both [--copy-srt] [--fallback-sdr] --json` |
| 一步串联 TTS + SRT + 渲染 | `node run.cjs <story.json> [--out ...] [--srt ...] [--work-dir ...] [--reuse] --json` |

详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与 [docs/MODULES.md](docs/MODULES.md)。

## 调用约定

- 自动化 / 外部程序调用时**一律加 `--json`**，只解析 `stdout`（进度与子进程日志都在 `stderr`）。
- 显式传入输出路径，不要依赖默认的 `build/` 目录（未指定时会重建 `build/`）。
- 字幕默认走**外挂 `.srt`**（`burnSubtitles=false`），增强脚本绝不处理字幕；如需复制同名 `.srt` 用 `--copy-srt`。
- GPU 任务（`tts_cli.cjs`、`enhance_video.cjs`）默认**串行执行**。
- 多语种混合（如中英混读）Base 音色克隆请**整句单次传 `--language Auto`**（自动保留 ICL 且默认 `non_streaming_mode=True`），不要拆成「中文 ICL + 英文 `x_vector_only`」拼接；若因长停顿必须切分跨语言短段，请显式加 `--keep-icl`。

## 工作站保护规则

1. **严禁**执行 `npm ci`、清空或重建 `node_modules/`、`.venv/`、`models/`（如本机存在 `本机说明.md`，请先核对共享目录联接说明）。
2. 改动前若会覆盖 `build/`，先备份需要保留的成片与音频。
3. 本仓库 `.gitignore` 采用**白名单机制**；新增需纳入版本控制的源码、脚本或文档时，必须同步在 `.gitignore` 放行。
4. 不要提交 `tools/`、`models/`、`backups/`、`test_artifacts/`、个人素材或本机私有路径。
5. 未经用户确认不要下载多 GB 模型或自动向 GitHub 推送。

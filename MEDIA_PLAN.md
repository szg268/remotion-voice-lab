# 本地多媒体创作工具包｜方案草案与接手清单

2026-12-24 · 基于 [7ad726e](https://github.com/szg268/remotion-voice-lab/tree/7ad726ee8e27585bc65919de6a41e22a502acc2b) · 仅记录设计。当前可用命令见 [README](README.md)。

## 下次从这里开始

目标是让 Codex 或其他 Agent 把一句创意快速做成可修改的工程和成片。沿用本仓库，优先复用 Windows 工作站已有的软件和模型。各步骤可单独运行，通过普通文件交接，GPU 任务默认串行。用户可以随时在 PS 或 PR 中接手精修。

**第一件事是确认目标机已有的 RTX 工具能否离线导出。** 先用一段自有的低清视频试做超分，再用一段带白字、暗场和高光的 SDR 视频试做 HDR。保留原片和对照样片。确认有效后，再把处理步骤接到渲染器。无需先改动配音环境或安装整套工具。

下次可以直接对 Agent 说：

> 先读 README.md 和 MEDIA_PLAN.md，对照目标电脑和仓库检查已装工具。先验证 RTX 离线增强，报告实际可用的功能和缺口，再按文末清单逐项实施。保护已有模型、角色素材和工程，完成一项就记录测试结果。

## 当前能跑什么

- [setup.ps1](setup.ps1) 使用 Python 3.12、PyTorch cu128，默认下载 Qwen3-TTS-12Hz-1.7B-CustomVoice。[依赖](requirements.txt)固定了 qwen-tts 0.1.1。
- [tts.py](tts.py) 使用 generate_custom_voice，默认 Serena 和 Chinese。Python 入口有语言和风格参数，[run.cjs](run.cjs) 还没有逐段传递。直接替换模型目录不足以切换到 Base。
- 当前分镜读取 title、voice、可选 image，旁白每段限 60 字符。[video.jsx](video.jsx) 显示静态配图和旁白。时间轴按 WAV 实际时长计算，输出 1080p / 30 fps、H.264 + AAC 的 build/video.mp4 和 build/captions.srt。画面已有字幕。
- build 下的输出会在重跑时重建。旧版 --reuse 按序号匹配 WAV，改台词、顺序或音色后不要复用。测试前保存旧成片。
- 用户记得目标机装过 RTX 增强工具，并已安装 Photoshop、Premiere Pro。软件版本、驱动、插件和命令行能力均待现场核实。

## 模块分工

下表是拟议的 Skill 划分。每个 Skill 说明输入输出、示例、检查方法和失败处理，底层脚本可独立调用。以后由 AGENTS.md 提供入口。当前没有要求安装全部组件。

| Skill | 工作范围 | 首选实现 |
| --- | --- | --- |
| asset-management | 归档原件、识别格式、读取元数据、记录来源 | ffprobe、Mutagen。受保护格式标记并跳过，接收可正常读取的授权素材 |
| audio-processing | 提取指定音轨、裁剪、转码、响度调整、混音 | FFmpeg |
| vocal-separation | 一次输出人声和伴奏 | 优先验证 UVR6 的 UVR_CLI.exe 与一个 Mel-Band RoFormer 二轨权重。CLI 不可用时再考虑 Audio Separator |
| voice-cloning | 角色库、多语言配音、试听 | Qwen3-TTS 1.7B Base，保留 CustomVoice 兼容旧稿 |
| photoshop | 分层、抠图、模板替换、导出透明 PNG | 验证 Windows 脚本调用、JSX 和已有动作，保留 PSD |
| remotion | 分镜、动画、图表、字幕及时间轴 | 延续现有工程，增加视频片段和可配置输出 |
| premiere | 剪辑、调色、转场、精修 | 重复操作优先验证 UXP。需要看画面时可用 Skydive 交互操作，保留 PR 工程 |
| video-enhancement | 素材超分、成片 HDR、硬件编码 | 优先复用本机工具，候选为 NVEncC + NVIDIA RTX Video |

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

- [ ] 盘点工作站，保存已有成片。用旧 example.json 跑通基线，记录实际版本和缺失项。
- [ ] 独立测试 VSR、HDR 和失败回退。目标是同一段素材可由 Remotion 或 PR 共用，禁用增强时旧流程照常运行。
- [ ] 接入视频分镜和可选后处理。用带字幕的低清片段验证画面比例、音画同步和 SRT 时间。
- [ ] 验证一个二轨模型。分别试听一段对白和一首授权歌曲，检查对白残留背景音和伴奏残留人声。
- [ ] 加入 Base 和角色库。用同一角色试听中日双语，再用旧稿确认兼容。只改一段台词时只重算相关音频。
- [ ] 整理 PS、PR 的最小可复用操作，补齐 Skill、AGENTS.md 和环境检查入口。用一份小工程验证可手动接手。

长期素材、模型和缓存放在 build 之外，原件、角色录音、个人工程和本机路径不提交。仓库当前 .gitignore 使用白名单，新增脚本和 Skill 时逐项放行。后续把已实测命令写回 README，并在这里记录日期、版本和未解决的问题。

## 上游参考

- [NVIDIA RTX Video SDK](https://developer.nvidia.com/rtx-video-sdk) · [NVEncC 参数表](https://github.com/rigaya/NVEnc/blob/master/NVEncC_Options.en.md)
- [UVR](https://github.com/Anjok07/ultimatevocalremovergui) · [Audio Separator](https://github.com/nomadkaraoke/python-audio-separator) · [Qwen TTS 0.1.1](https://pypi.org/project/qwen-tts/0.1.1/)
- [Photoshop 脚本](https://helpx.adobe.com/photoshop/desktop/automate-tasks/automation-settings-and-presets/automate-photoshop-with-scripts.html) · [Premiere UXP](https://developer.adobe.com/premiere/uxp/ppro-reference/) · [Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)

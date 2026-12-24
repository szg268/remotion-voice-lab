# Remotion Voice Lab

把中文分镜稿做成有旁白、有字幕的讲解视频。在 Windows 上用本机 NVIDIA 显卡合成声音，Remotion 按每段 WAV 的实际长度排时间轴，输出 1080p / 30 fps 的 H.264 + AAC 视频和独立 SRT。画面默认用文字，也可以给每段配一张图。

> **后续开发** · [本地多媒体创作工具包方案与接手清单](MEDIA_PLAN.md) 记录了 RTX 增强、音轨分离、角色配音和 PS / PR 集成计划。下文仍为当前可用流程。

## 第一次运行

准备支持 BF16 的 NVIDIA 显卡、兼容 CUDA 12.8 的驱动、Node.js 24、npm、uv、FFmpeg 和 ffprobe。建议使用 PowerShell 7。安装、下载模型和首次获取浏览器需要联网。推理在本机完成。

```powershell
git clone https://github.com/szg268/remotion-voice-lab.git
cd remotion-voice-lab
.\setup.ps1 -DownloadModel
node run.cjs example.json
```

脚本使用 Python 3.12 和 PyTorch cu128。已有模型可放到 `models/Qwen3-TTS-12Hz-1.7B-CustomVoice/`，然后运行 `.\setup.ps1`。请确认 config.json 就在该目录下。已存在 node_modules 时脚本会跳过 npm install，避免改动共享依赖。

打开 `build/video.mp4` 看成片，`build/captions.srt` 可导入剪辑软件。画面已显示旁白，播放时无需再加载字幕。**每次运行都会重建本目录下的 build 子目录内容，请先备份要保留的成片和音频。** 同一目录一次只跑一个任务。

## 换成自己的稿子

将下列内容存成 UTF-8 的 story.json，配图路径相对于 JSON 文件。没有配图时删去 image 字段。

```json
[
  {"title":"下雪了","voice":"你上一次看见雪，是什么时候？","image":"images/snow.jpg"},
  {"title":"车站","voice":"我记得那天，站台上只剩了一把伞。"}
]
```

每段必须有 title 和 voice，旁白最多 60 个字符，标点也计入。建议一句一段，标题尽量短。默认音色为 Serena。

```powershell
$env:VOICE_SPEAKER = "Serena"
node run.cjs story.json
```

只换标题、图片或修改 video.jsx，可以运行 `node run.cjs story.json --reuse`。音频按 build/audio/0001.wav 起顺序匹配，程序不会核对台词。改动文案、顺序或音色后请去掉 --reuse。

## 排查问题

- 显存不足时先关闭其他占用显存的应用，再将 run.cjs 中的 --batch-size 从 2 调到 1。
- 缺少 SoX 或 flash-attn 时可能显示警告。本项目的示例在两者缺失时也能完成，注意查看后续是否有实际报错。
- 如需微调读音，在项目根目录新建 pronounce.json，例如 `{"replacements":[["重庆","虫庆"]]}`。替换仅用于朗读，字幕保留原文。

## 授权

本仓库代码采用 MIT 许可。模型、Remotion 和其他第三方依赖适用各自的许可，请在使用前查看 [模型说明](https://modelscope.cn/models/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) 和 [Remotion 许可](https://www.remotion.dev/license)。仓库不含模型权重、个人素材和成片。

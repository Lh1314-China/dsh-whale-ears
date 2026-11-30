# 鲸鱼耳朵 · dsh-whale-ears

在输入框旁边加一个麦克风按钮：点开，对着麦克风说话，说的话会被识别成文字，直接送进当前会话。

## 它能做什么

- 在会话输入框的工具栏里放一个「耳朵」按钮（`conversation.composer.dock` 槽位），不占用模型工具。
- 点开后浏览器按 16 kHz 单声道录音，音量过阈值才开始切段：静音 850 ms 收尾，单段最短 350 ms、最长 15 秒。
- 每段音频编码成 PCM16 WAV，交给 DSH 的语音识别服务转成文字（默认中文）。
- 转写文字加上 `〔语音〕` 前缀，以排队模式送进当前会话，和手动输入的消息走同一条路。
- 回声保护：当前会话正在输出（`running`）时暂停收音并丢弃这一段，输出结束后再等 2.5 秒才恢复，避免把自己的声音听回去。
- 打不开麦克风、识别失败、拿不到会话 id，都会在按钮旁边显示一行提示，不会静默吞掉。

### 工具

这个插件**不注册任何模型侧工具**。Host 侧 `index.js` 只有一个空的 `apply()`，能力全部在浏览器端 `client.js`，入口是输入框旁边的麦克风按钮。工具列表里看不到它是正常的。

## 装之前要知道

- 只在 DSH 的 Web / 桌面界面里生效；纯命令行会话没有输入框，也就没有按钮。
- 需要浏览器授权麦克风；DSH 桌面端首次点击会弹系统权限框。
- 识别不是浏览器本地做的，而是调用 DSH Host 的 `speech` 服务。所以必须先启用 DSH 官方的「语音输入」包并把模型准备好（见下一节）；只装本插件、没装语音输入包时，点击后会提示 `cannot get property "remote.speech"` 或转写失败。
- 识别结果**原样**送进会话，不做名字纠正、不做标点重写；同音字错误由识别模型决定。
- 录音只在内存里活着：切段、编码、发送，不写音频文件，不保留历史。
- 会话忙碌时不收音（见回声保护），所以模型正在回答时说的话不会被记下。
- 装完需要重启 DSH，按钮才会出现。

## 和谁一起用

| 插件 | 为什么 |
| --- | --- |
| `dsh-whale-gaze` | 说话进会话、画面交给 gaze：一句「看下我这边」被转成文字后，模型可以直接调 `eye_see` 看当前摄像头或窗口，不用再打字。 |
| `dsh-whale-sight` | 一句「帮我看这段视频」转成文字后，模型紧接着用 `watch_video` 抽帧；说话交代任务、sight 负责看片。 |
| `dsh-whale-eyes` | 语音说「我现在在弄什么」，`screen_sight` 同时给出前台应用和窗口标题，两边拼起来才是完整情境。 |

## 需要额外装的软件

不需要装 Python、whisper.cpp、系统语音包或任何云端密钥；但语音识别本身由 DSH 的官方语音输入包提供，必须先满足下面两条：

1. **DSH 语音输入包** `@deepseek-ai/dsh-experimental-voice-input-bundle`
   在 DSH 的插件管理页启用「语音输入」。它会注册本地 SenseVoice 识别器和 `remote.speech` 服务。仓库与说明：
   <https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/experimental/voice-input-bundle>
2. **SenseVoiceSmall ONNX 模型**（INT8 约 239 MB，另有 Silero VAD 约 1.8 MB）
   不会随插件包下载。在「语音输入」的详情页点「下载并准备」，DSH 会从 Hugging Face（<https://huggingface.co>）或 HF-Mirror（<https://hf-mirror.com>）拉取并校验，缓存在 `%USERPROFILE%\.dsh\speech-to-text\sensevoice`。没有准备模型时，转写会直接报错——**转写不会自动触发下载**。

## 安装

### 一键包（Windows）

1. 解压压缩包到任意目录；
2. 双击 `install.cmd`；
3. 想先看它要做什么，就在 PowerShell 里跑 `.\install.ps1 -DryRun`（不会改任何东西）。

脚本会找 `dsh` 命令、校验 SHA256、备份 profile 的 `package.json`，再装进 `desktop` profile。装完**重启 DSH**，并确认「语音输入」包已启用、模型已准备。

### npm

```powershell
dsh plugin --profile desktop add dsh-whale-ears@0.2.1
```

## 卸载

```powershell
dsh plugin --profile desktop remove dsh-whale-ears
```

卸载只移除按钮和前端代码，不删除已下载的 SenseVoice 模型缓存（那是语音输入包的资源）。

## 许可

MIT © 2026 Lh1314-China

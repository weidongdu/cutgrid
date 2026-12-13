# 格剪 CutGrid

**不重编码的视频剪切工具。** 按关键帧整格切、按顺序拼、流复制导出——不解码，也不编码。

![界面截图](docs/screenshot.png)

> 截图来自 ffmpeg `testsrc2` 合成的测试素材，不是真实影像。

## 为什么不做重编码

大多数剪辑工具导出的方式是**重编码**：把整段素材解码一遍，重新编码一遍，再写出去。代价是实打实的——CPU 长时间满载、耗时长（一小时 4K 素材往往是几十分钟起）、画质再被压一次、中间还要额外占几十 GB 临时文件。

格剪不做这件事。它只做**流复制**（`ffmpeg -c copy`）：把原片的码流按你选好的格子切下来、按顺序拼起来。所以：

- **无需渲染**，CPU 基本空闲，耗时只取决于磁盘读写速度，与分辨率、时长无关
- **不产生新的编码损失**——导出是原片码流的重新排列，不是重新压缩
- **没有中间文件**，不会为了剪 30 秒先生成几十 GB 临时素材
- 导出后自动做 `streamhash` 逐流 SHA256 比对，与源文件不一致就报错，这是可验证的事实而不是承诺

## 快速开始

需要 **Node.js ≥ 20** 和 **ffmpeg / ffprobe**（两个 CLI 都要在 `PATH` 里，或用 `--ffmpeg-dir` 指定目录）。

```bash
git clone https://github.com/weidongdu/cutgrid.git
cd cutgrid
node server.mjs                # 默认 http://127.0.0.1:17860
```

打开浏览器访问该地址，或者先跑一次环境自检：

```bash
node doctor.mjs                # 检查 node / ffmpeg / ffprobe / 端口
```

可选参数：

```bash
node server.mjs --port 8080 --host 127.0.0.1 --ffmpeg-dir /path/to/ffmpeg
```

## 操作指南视频

第一次打开且还没有导入工程时，会自动弹出一段 **35 秒操作演示**：用真实界面逐步演示导入、选格、加入、排序、导出。之后不再自动打扰，随时可以从顶部菜单「▶ 操作指南」或空状态里的按钮重新打开（`localStorage` 记住已看过）。

视频是 `docs/guide.mp4`，由服务端以 HTTP Range 提供，可拖动进度。演示素材由代码生成（马卡龙色小方块动画），**不含任何真实影像**；视频与步骤文字都在本地，不联网、不上传。

## 怎么用

1. **导入**：点「选择文件」或把视频绝对路径粘进输入框（浏览器不会把本地路径交给网页，所以两条路都留了）
2. **看画面**：扫描完自动出关键帧缩略图与音轨波形，播放器可播画面和声音
3. **选格**：在原片 GOP 轨上单击 / `Shift+单击` 选一段连续格子
4. **加入输出轨**：片段会**落在它取材的那些 GOP 正下方**——上下同列对齐，空档就是"这段原片没用"
5. **排序 / 复制 / 删除**：输出轨的排列顺序即导出顺序，右侧「输出清单」同步显示
6. **导出**：选输出目录与文件名，确认命令后执行；结果区给出文件名、目录、完整路径，可一键播放 / 打开文件夹 / 复制路径

## 它不做什么

这些是刻意不做，不是没做完：

| 不做 | 原因 |
|---|---|
| 特效、转场、贴纸、字幕烧录、变速 | 每一项都必须整段重编码，正是本项目要避免的算力与时间浪费 |
| 帧级精确切割 | 切点只能落在关键帧上，粒度是 GOP 级。这是零重编码换来的，写在明面上而不是藏起来 |
| 云端素材库、账号、一键投稿 | 本地工具，不做平台耦合 |
| 修改原片 | 全程只读源文件，所有写入发生在工作目录 `.cutgrid/` |

**前提**：如果素材的关键帧间隔很大（例如 10 秒一个 I 帧），最细的切割粒度就是 10 秒。界面会显式告诉你"本素材最小切分粒度 N 秒"，不会偷偷转码去换精度。

## 工作原理

```
ffprobe -skip_frame nokey  →  关键帧列表  →  GOP 格子（每个格子 = 一个可独立解码的单元）
        ↓
你在格子上选区间 → 输出轨（有序的 GOP 区间列表）
        ↓
ffmpeg -c copy + concat demuxer  →  导出文件
        ↓
streamhash(SHA256) 源 vs 导出，逐流比对 → 一致才报成功
```

因为每个格子都是可独立解码的 GOP，切割不会产生非法切点，拼接也不需要重编码——时间轴本身就是"合法的切割点集合"，这一点是结构保证的，不是靠事后修正。

预览走浏览器原生解码（`<video>` + HTTP Range），缩略图只解码 I 帧、波形只取低采样率音频包络，二者都只用于预览，不参与导出。

## 与其他工具的关系

- **命令行 ffmpeg**：能力等价，但 `-ss` + `-c copy` 的起点会静默回退到前一个关键帧，事后才发现；且分割与合并是两次割裂的操作，命令不可见
- **同类无损剪切 GUI**：本项目的差异在于把关键帧做成**可见、可点、不可能点错的格子**，而不是在连续时间轴上任意打点后再被动接受修正
- **消费级剪辑软件**：手感好、上手快，但任何编辑都会重编码；本工具只解决"快速删掉不要的片段"这一件事，不试图取代它们

本项目为独立实现：只调用 `ffmpeg` / `ffprobe` 两个命令行程序，未使用任何其他剪辑项目的代码，与上述软件无任何关联或背书关系。

## 目录结构

```
server.mjs          Node 内置模块手写 HTTP 服务（零第三方依赖）
doctor.mjs          环境自检
index.html          单文件 UI（原生 JS + 内联 SVG/CSS）
src/                探测、切片、拼接、校验、媒体端点、跨平台打开目录
docs/               产品 / 系统 / 开发三份文档 + guide.mp4 操作演示 + screenshot.png
test/               单元 + 集成测试，以及 CDP 自动化度量脚本
```

## 开发与测试

```bash
npm test                        # 单元 + 集成，8 个用例
node doctor.mjs                 # 环境自检
```

UI 层的自动化验证走 Chrome DevTools Protocol，需要先起一个带调试端口的 Chromium 系浏览器：

```bash
node test/cdp-launch.mjs        # 可用 CUTGRID_BROWSER 指定浏览器路径，CDP_PORT 指定端口
node test/ux-interact.mjs       # 双轨列对齐、工具栏禁用态、导出结果区、reveal 路径校验
node test/ux-probe.mjs          # 三档缩放下的列对齐偏差测量
```

测试素材：`test/fixtures/sample.mp4`（ffmpeg 生成的彩条 + 时间码，合成画面）。要更大更花的演示素材可自行生成：

```bash
ffmpeg -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=40" \
       -f lavfi -i "sine=frequency=440:duration=40" \
       -c:v libx264 -g 60 -keyint_min 60 -sc_threshold 0 -pix_fmt yuv420p \
       -c:a aac -shortest test/fixtures/demo.mp4
```

## 许可

[MIT](LICENSE)。可自由使用、修改、商用、闭源分发。

ffmpeg / ffprobe 是独立程序，**不随本仓库分发**；请自行安装，并遵循其 LGPL / GPL 条款。

---

## English

**CutGrid** — cut and merge video on keyframe boundaries with **zero re-encoding**.

No render, no quality loss, no wasted CPU. Export is `ffmpeg -c copy` plus the concat demuxer, then a per-stream `streamhash` (SHA256) comparison against the source — if the bytes differ, it fails loudly.

**What it is not**: no effects, transitions, burned-in subtitles or speed changes (all require a full re-encode); cuts snap to keyframes, so granularity is GOP-level by design; nothing is uploaded anywhere.

```bash
git clone https://github.com/weidongdu/cutgrid.git && cd cutgrid
node server.mjs     # http://127.0.0.1:17860  (needs Node >= 20 and ffmpeg/ffprobe on PATH)
```

MIT licensed. Independent implementation — it shells out to `ffmpeg`/`ffprobe` and uses no code from other editors.

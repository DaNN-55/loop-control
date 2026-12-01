# 共绩 H3 下发、验收与交付

生产单、工作区和首帧由上游准备。本目录的命令可在终端直接运行。

## 本机所有者登录

下发和交付需要运行中的 Loop Control、Worker 和 Node 24。用 `LOOP_OWNER_EMAIL`、`LOOP_OWNER_PASSWORD` 登录当前所有者，也可向同一进程提供有效的 `LOOP_OWNER_SESSION`。`LOOP_CONTROL_ORIGIN` 默认 `http://127.0.0.1:5174`，仅支持本机地址。凭证用环境变量或仅本人可读的环境文件注入。

## 检查服务和下发

```sh
node scripts/suanli/submit.mjs check --connection <制作服务连接UUID> --fallback-connection <备用连接UUID>
node scripts/suanli/submit.mjs dispatch --connection <连接UUID> --episode <生产单UUID> \
  --first-frame <首帧素材版本UUID> --prompt-file ./prompt.txt --reservation-cents 33
node scripts/suanli/submit.mjs dispatch --connection <连接UUID> --episode <生产单UUID> \
  --first-frame <首帧素材版本UUID> --prompt-file ./prompt.txt --reservation-cents 33 \
  --fallback-connection <备用连接UUID> --submit
```

`check` 使用「制作服务」已有凭证探活，查看 H3 网关和 CUDA 是否就绪。`dispatch` 默认输出当前连接、镜头和费用的确认摘要。加 `--submit` 且探活通过时，按现有费用确认流程下发一条固定 5 秒的首帧图生视频。33 分是示例预留额。多镜头工作区用 `--target-item` 指定目标片段 ID，单镜头工作区可省略。

可省略备用连接，也可重复传入 `--fallback-connection` 指定备用顺序。命令按顺序探活，使用第一个就绪的制作服务连接，并记录此前失败的连接和原因。连接绑定的 GPU 部署需要提前配置。所有连接都未就绪时停止。已有任务的回执沿原连接和原任务号处理，切换仅用于尚未下发的请求。

下发结果返回 `episodeId` 和 `taskId`，可直接交给取回命令。相同输入再次运行时返回已有任务和当前回执，已知回执与未知状态可以区分。目标已有不同生成记录时先停在原生产单核对。

## H3 实例网关（v2）

旧的 `MiniMax-H3-Turbo` 请求（`768P`、`adaptive`、提示词 + 首帧、5 秒）及旧任务回执仍可使用。升级检查仍使用带网关鉴权的 `GET /v2/query/video_generation?page_num=1&page_size=1`；已就绪的 v2 网关返回 `items: []` 和 `h3_gateway_version: 2`。该检查不提交生成，也不验证 GPU 上的每种工作流。

扩展请求仍使用相同模型名、分辨率请求标签 `768P` 和比例请求标签 `adaptive`。实际画布由 `h3_settings.width` 与 `height` 决定（默认 768×1344）。`content` 先放一项文本，随后放可选的 `first_frame` / `last_frame`，或改用 `reference_image` / `reference_video` / `reference_audio`。不传媒体走纯文本。表中媒体使用 `data:<mime>;base64,…`，不支持外链：

| 内容类型 | 格式 | 上限 |
| --- | --- | --- |
| `image_url` | PNG、JPEG | 每张 10 MiB；首尾各一张，或最多九张参考图 |
| `video_url` | MP4 | 每条 20 MiB，最多三条 |
| `audio_url` | WAV、MP3、M4A | 每条 10 MiB，最多三条 |

每个请求最多 12 项媒体、解码后合计 40 MiB，JSON 总大小最多 56 MiB。参考视频和音频每条 2–15 秒，视频、音频各合计最多 15 秒。需要参考视频自己的音轨时，在该 `video_url` 内容项设置 `include_source_audio: true`；没有音轨会拒绝请求。视频统一转换为 24 fps 并限制尺寸，音频转换为 32 kHz 双声道。实例需安装 FFmpeg 和 FFprobe，以及支持 libx264/AAC 的 FFmpeg。

`h3_settings` 可选配置为 `width`, `height`, `frames`, `seed`, `sampler`, `scheduler`, `steps`, `denoise`, `loraStrength`, `shiftVideo`, `shiftAudio`, `fps`, `referenceImageSize`, `includeAudio`。宽高各 256–2048，步进 32，画布最多 1536×1024 像素；`frames` 为 H3 的 24 fps 原生帧数，90–362、步进 17；未指定时按 4–15 秒请求向上取到可用帧档。普通请求裁到目标秒数；显式帧数或传了尾帧的请求保留原生时长。`fps`（12–60）改的是输出采样帧率，不改变模型时长。`includeAudio: false` 输出无音轨；`seed: null` 或不传均随机。

部署包包含同目录的 `h3-gateway.py` 和 `h3-workflow.json`；继续使用原有 `LOOP_H3_DATA` 以保留回执。离线验证：`python3 -B -m unittest discover -s scripts/suanli -p test_h3_gateway.py -v`。测试验证 HTTP、ComfyUI 图接线和本地媒体处理，不替代实例 GPU 生成验证。参考素材接线依据 [ComfyUI v0.31.0 节点定义](https://github.com/Comfy-Org/ComfyUI/blob/v0.31.0/comfy_extras/nodes_minimax_h3.py)及 [Autogrow 输入格式](https://github.com/Comfy-Org/ComfyUI/blob/v0.31.0/comfy_api/latest/_io.py)。

### 单实例接单保护

提交新生成前，网关检查 ComfyUI 队列、输入/输出/网关数据目录的剩余空间与 inode、CUDA 显存遥测是否有效，以及可读取的 cgroup v2 容器内存余量。通过此网关提交的生成最多一条在途；直接通过 ComfyUI 提交的请求不受该网关锁控制。默认磁盘余量为 1024 MiB、128 个可用 inode，有限额的 cgroup 内存余量默认至少 2048 MiB。通过 `LOOP_H3_MIN_DISK_MIB`、`LOOP_H3_MIN_FREE_INODES`、`LOOP_H3_MIN_CGROUP_MEMORY_MIB` 调整；修改 ComfyUI 目录时同步指定 `LOOP_H3_COMFY_INPUT`、`LOOP_H3_COMFY_OUTPUT`。这些余量是保护线，不是对高规格任务的容量保证。尤其不按空闲 VRAM 设硬阈值，以免误挡已加载模型的热实例。

原鉴权探活和原任务查询/取回仍保留。只读保护检查为 `GET /v2/query/video_generation?page_num=1&page_size=1&admission=1`，检查 `admission.ready`；未通过时查看 `admission.code`。拦截时不上传素材、不向 ComfyUI 提交新生成，也不自动清理文件。回执与待取回视频的持久化仍是独立配置。

## 原任务取回和交付

验收需要 FFmpeg 和 FFprobe。

```sh
node scripts/suanli/deliver.mjs --wait-seconds 600 <生产单UUID> <现有视频任务UUID>
node scripts/suanli/deliver.mjs --deliver --yuan-per-second 0.000903 <生产单UUID> <现有视频任务UUID>
```

默认等 Worker 按原任务号取回，验收原片及已有成片并输出 JSON。加 `--deliver` 后可采用单镜头五秒工作区里的指定候选、导出、确认并等待本地交付包校验完成。已有交付可再次执行校验。加 `--resume-download` 可恢复已握有共绩回执、平台判定可恢复的原任务。多镜头、现有编辑有冲突、已失效或回执不明确的任务会返回错误。该命令只接收已经存在的任务 ID。

JSON 的耗时包含 Loop Control 的任务创建、开始向供应商发请求和取回，以及本次命令实际执行的验收、采用、导出、确认和等待交付。云端 GPU 纯执行时间需要 ComfyUI 的开始和成功事件。可选的费率用于估算从任务创建到取回期间的实例费用。预留金额和实际云账单各用自己的字段。旧版后端缺少的新时间字段会输出 `null`。

## 共绩平台查询

管理平台查询使用共绩 Open API 的 Token 模式。`SUANLI_OPENAPI_TOKEN` 与 Loop Control 中的 H3 网关凭证用途不同。

```sh
node scripts/suanli/platform.mjs inventory --gpu 5090
node scripts/suanli/platform.mjs nodes --tenant <租户数字ID> --deployment <部署数字ID>
node scripts/suanli/platform.mjs billing --from '2026-11-27T00:00:00+08:00' --to '2026-11-28T00:00:00+08:00' --range day
```

节点和账单用 `--page` 翻页。账单可用 `--deployment` 筛选本页并输出人民币金额。库存报价及节点费用字段保留平台原值。账户现金余额仍可在共绩费用中心查看。

- [共绩 Open API 与鉴权](https://docs.suanli.cn/api-key/overview)
- [库存查询](https://s.apifox.cn/6aa360d3-d8f2-471e-b841-3a35c33a7b7c/api-296881020)
- [节点查询](https://s.apifox.cn/6aa360d3-d8f2-471e-b841-3a35c33a7b7c/api-296885186)
- [任务账单](https://s.apifox.cn/6aa360d3-d8f2-471e-b841-3a35c33a7b7c/api-406942396)

# MiniMax H3 API、租 GPU 和自部署视频模型的成本

快照为 2026-11-24（北京时间）。下表用国内 API 刊例、GPU 公开小时价和公开基准计算。没有租卡、调用付费 API 或用 loop-control 镜头试片。当前结论是 **能集中跑批时，自部署 H3-Base 的纯算力费通常低于 H3 API。先测 LTX-2.5 Distilled 和 H3-Base，日常无声首帧继续以百炼 Wan 2.6 I2V Flash 做成本基线。**

## 先看一条 5 秒镜头

假设 768p 输出 5 秒，输入在免费图片额度内，或额外带 5 秒参考视频。H3 系列旗舰档每次前 5 张图免费，音频输入免费。国内原厂按视频输入和输出各自的秒数计费。H3 标准、Highspeed、Lite 支持 4–15 秒，下表按 5 秒举例。 [MiniMax 国内价表](https://platform.minimax.cn/docs/pricing/overview.md)

| MiniMax 档位 | 输出 | 元/输出秒 | 纯图 5 秒 | 另带 5 秒参考视频 |
| --- | --- | ---: | ---: | ---: |
| H3 标准 | 768p | 0.50 | 2.50 | 5.00 |
| H3 Highspeed | 768p | 0.40 | 2.00 | 4.00 |
| H3 Highspeed | 480p | 0.26 | 1.30 | 2.60 |
| H3 Lite | 768p | 0.26 | 1.30 | 2.60 |
| H3 Lite | 480p | 0.16 | 0.80 | 1.60 |
| H3 标准 | 2K | 0.80 | 4.00 | 8.00 |

自部署可用的 H3-Base 是约 768p 的开放权重，含 FL2VA（首帧、尾帧或首尾帧）和 Ref2VA（图、视频、音频参考），原生同步生成视频与立体声。官方在线流程的 Context-IR 和 2K 再生成没有随权重发布。可自行处理提示词，也可调用按 token 计费的官方 Context-IR。若走 768p 本地生成再接官方 2K 再生成，追加输出费 ¥0.30/秒，原始参考素材也按再生成价表重新计费。5 秒纯图输出的再生成部分为 ¥1.50，另计算力与可选的 Context-IR。国内再生成接口支持提交符合规格的源视频 `base_video`，实际账户可用性及扣费仍需实测。 [再生成接口](https://platform.minimax.cn/docs/api-reference/video-generation-v2-regeneration)自部署样例和三个 API 档位的价格可对比，同一镜头的画质、指令跟随和可用率仍须对拍。 [MiniMax H3 模型与官方流程](https://github.com/MiniMax-AI/MiniMax-H3#recommended-workflow) [MiniMax 国内价表](https://platform.minimax.cn/docs/pricing/overview.md)

第三方按量对照，fal H3 Max Turbo 图生 768p 的 11 月 16 日起标准价是 $0.04/秒，5 秒 $0.20。百炼 Wan 2.7 I2V 东京全球部署的模型页列价 ¥0.086012/秒，5 秒约 ¥0.43，该档位仍需核对实际账号可用性和扣费。 [fal 图生端点](https://fal.ai/models/minimax/h3-max-turbo/image-to-video) [百炼 Wan 2.7 I2V 模型页](https://help.aliyun.com/zh/model-studio/wan2-7-i2v)

## 租卡推理耗时和开机计费

算家云官网展示的起价为 RTX 5090 32 GB **¥2.68/小时**、RTX 4090 24 GB **¥1.24/小时**。AutoDL 官网公开价是 **¥2.78/小时**和 **¥1.88/小时**。实际结算价和可租配置以开机报价为准，尤其要核对内存和数据盘。AutoDL 按开关机之间的时间精确到秒结算，付费数据盘在关机后仍可能计费。 [算家云报价](https://suanjiayun.com/?source=osc) [AutoDL 报价](https://www.autodl.com/home?channel=00000000000000000000000040000001&version=7.60.5.106) [AutoDL 计费](https://www.autodl.com/docs/price/) [AutoDL 数据盘](https://www.autodl.com/docs/local_disk/)

| 公开测试，单张 RTX 5090 | 生成约 5 秒视频耗时 | 连跑每小时生成数 | 纯算力费，按 ¥2.68/小时 |
| --- | ---: | ---: | ---: |
| H3-Base，NVIDIA 原始参考实现，1344×768、24 fps、50 步 | 17.4 分钟 | 3.4 | ¥0.78 |
| H3-Base，NVIDIA Sol Engine 同档优化 | 3.85 分钟 | 15.6 | ¥0.17 |
| H3-Base，独立 ComfyUI 量化 20 步热跑，1344×768 | 7.78 分钟 | 7.7 | ¥0.35 |

NVIDIA 用约 5 秒的有声片（124 帧）测端到端耗时，未优化和 Sol 优化分别为 1,045.4 秒和 231.2 秒。Sol 采用稀疏注意力、跨步缓存等优化。独立 ComfyUI 记录的 768p 20 步 5 秒和 10 秒分别耗时 467 秒和 1,263 秒，约 ¥0.35 和 ¥0.94。另有 LightX2V 团队在单张 5090 上报告 15 秒 768×1344 有声文生耗时 72.4 秒，折约 ¥0.054。该数字只覆盖生成侧，使用少步蒸馏和 FP8 等优化。长片、多参考和不同工作流需要分别计时。 [LightX2V 基准](https://light-ai.top/LightX2V-BLOG/posts/MiniMax-H3-Inference-Optimization-EN/)独立 ComfyUI 测试占用约 58 GB 系统内存。上述耗时是指定工作流的公开测量，计算出来的租金不含镜像准备、加载、空等、传输、盘费和人工。 [NVIDIA Sol Engine 实测](https://nvlabs.github.io/Sana/Sol-Engine/H3-OnDevice/) [独立 ComfyUI 测试](https://github.com/agent-next/video-agent/blob/master/docs/h3/BENCHMARK.md)

按 5090 ¥2.68/小时和相同采用率计算，要低于 H3 Lite 768p 的 ¥1.30/条，每次生成可分摊约 **29 分钟**开机时间。若比较 ¥0.75/条的百炼 720p 无声首帧，这条线约 **17 分钟**。 GPU 一半开机时间用于生成时，推理本身应分别低于约 14.6 分钟和 8.4 分钟，才能达到上述成本，额外存储与管理费用还会缩短这些时间。连续开 730 小时约 ¥1,956，按需关机可避免低单量时累积这笔计算费。 [百炼 Wan 2.6 I2V Flash 计费](https://help.aliyun.com/zh/model-studio/wan2-6-i2v-flash) [算家云报价](https://suanjiayun.com/?source=osc)

沿用[上次视频成本示例](2026-11-24-video-api-pricing-and-budget.md#月费用示例)的用量。每月 100 条成片，每条采用 3 个 5 秒镜头，每个镜头生成两次，共 **600 次生成**。假设同为纯图输入，各路线采用率相同，未计入盘费和人工。

| 路线 | 计算用量 | 月费 |
| --- | ---: | ---: |
| H3 标准 API 768p | 3,000 输出秒 | ¥1,500 |
| H3 Highspeed API 768p | 3,000 输出秒 | ¥1,200 |
| H3 Lite API 768p | 3,000 输出秒 | ¥780 |
| 百炼 Wan 2.6 I2V Flash 720p 有声 / 无声 | 3,000 输出秒 | ¥900 / ¥450 |
| H3-Base Sol，GPU 连跑 / 开机时间 50% 用于生成 | 38.5 / 77.1 开机小时 | ¥103 / ¥207 |
| H3-Base 原始参考实现，GPU 连跑 / 开机时间 50% 用于生成 | 174.2 / 348.5 开机小时 | ¥467 / ¥934 |

以上是按公开测试套用的预算情景。采用率不同时，按 **总支出 ÷ 最终剪进成片的秒数** 比较，把废稿、付费失败、剪掉的秒数、机器闲置、盘费和人工计入。比如 H3-Base Sol 在 50% 开机时间用于生成时约 ¥0.34/次，达到 H3 Lite 采用率的约 26% 时，在这组假设下持平纯计算成本。对比时还要满足画质和截稿时间。 [NVIDIA Sol Engine 实测](https://nvlabs.github.io/Sana/Sol-Engine/H3-OnDevice/) [MiniMax 国内价表](https://platform.minimax.cn/docs/pricing/overview.md) [百炼 Wan 2.6 I2V Flash 计费](https://help.aliyun.com/zh/model-studio/wan2-6-i2v-flash)

## 优先对拍的自部署模型

| 模型 | 用途 | 公开性能和纯算力估价 |
| --- | --- | --- |
| **LTX-2.5 Distilled（22B 蒸馏）** | 首选有声文生、图生、音频驱动和多镜头试验。Lightricks 开放蒸馏权重，支持本地部署。 | 独立作者实测 5090，官方 ComfyUI 文生模板，1280×704、24 fps、5.04 秒含音频，43.15 秒约 ¥0.032。单个文生样本，图生速度和采用率待测。官方桌面文档在 5090 上列出 720p 10 秒单段、20 秒流式，1080p 20 秒分三段，4K 10 秒约 26 分钟。 [模型与推理](https://github.com/Lightricks/LTX-2) [官方硬件实测](https://github.com/Lightricks/LTX-Desktop/blob/main/docs/hardware-compatibility.md#text-image--audio-generation-t2vi2va2v) [独立实测](https://note.com/ai_drive/n/n7de65cfd5f20) |
| **Wan 2.2 TI2V-5B** | 720p、24 fps 的无声文生和首帧图生，适合已有口播配音的分镜。 | 官方说明 RTX 4090 24 GB 上约 5 秒 720p 视频少于 9 分钟。按 ¥1.24–1.88/小时估算，跑满 9 分钟约 ¥0.19–0.28。独立图生测试的 5.04 秒样例中位数为 526 秒。 [Wan 2.2 项目](https://github.com/Wan-Video/Wan2.2) [独立图生实测](https://github.com/MindrLabs/image-to-video-wan) |
| **Wan 2.2 I2V-A14B + TurboDiffusion** | 720p 无声图生，适合验证动作分镜。 | 研究团队单张 RTX 5090 跑 5 秒图生测得 38 秒，约 ¥0.028，仅代表该加速配置。 [TurboDiffusion 技术报告](https://jt-zhang.github.io/files/TurboDiffusion_Technical_Report.pdf) |
| **Wan 2.1 I2V-14B + LightX2V 蒸馏** | 优先验证 720p 无声首帧的速度与质量。 | LightX2V 作者历史实测 RTX 4090 约 171–183 秒/5 秒，按 ¥1.24–1.88/小时约 ¥0.06–0.10。使用 81 帧的测试配置，和 24 fps 的 Wan 2.2/H3 不同。 [LightX2V 实测](https://github.com/ModelTC/LightX2V/blob/main/docs/EN/source/getting_started/benchmark_source.md#-rtx-4090-environment-24gb-vram) |
| **HunyuanVideo-1.5 480p 蒸馏** | 低价草稿和低成本首帧画面。官方也有 720p I2V 档和超分。 | 腾讯公布 RTX 4090 上 480p I2V 的 8 或 12 步蒸馏流程可在 75 秒内完成，按 ¥1.24–1.88/小时约 ¥0.026–0.039/次。这个速度口径仅用于 480p 蒸馏调用。 [腾讯模型与实测](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5) |

LTX 适合有声的常规首帧镜头，H3-Base 的 Ref2VA 可用来对拍多图、多视频或音频参考。LTX 的图生、音频驱动和社区工作流各有输入契约，多素材参考镜头应和原 H3 API 同条件比较。Wan 适合已有口播音轨、允许无声画面的低价镜头。部署区域或对外提供服务时，根据实际使用方式核对权重许可证。Wan 2.2 标为 Apache 2.0，MiniMax、LTX 和 Hunyuan 分别采用各自的模型许可。 [H3 许可](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) [LTX 模型许可](https://github.com/Lightricks/LTX-2#full-model-list) [Wan 2.2 许可](https://github.com/Wan-Video/Wan2.2/blob/main/LICENSE.txt) [Hunyuan 1.5 许可](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/LICENSE)

## loop-control 的最小验证

先用同一批真实 9:16 镜头和同样的 5 秒输出目标，分两组对拍。常规图生组以百炼 Wan 2.6 I2V Flash 720p 无声作为成本基线，与 LTX-2.5 Distilled 和一个自部署 Wan 方案比。多参考或原声组用 H3 Lite 和 H3-Base 比，至少覆盖一条多图、一条带参考视频和一条要用原声的镜头。记录各路线的开机计费秒、冷启动、生成与下载耗时、素材一致性、运动、音画同步、人工改稿和最终采用秒数。只有在同一批素材达到成片要求后，才有数据支持决定是否将某类镜头切到租卡跑批。

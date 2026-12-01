# loop-control 视频模型 API 选型和成本

快照为 2026-11-24（北京时间）。覆盖近期的图生视频、参考生视频及现有低价对照，含模型原厂和有公开报价的聚合渠道。Excel 按人民币每输出秒升序，保留渠道、分辨率、单次时长、原声、原始计费和价源。供应商公开报价用于估算，美元按 1 USD = 6.7111 CNY。服务账户权限、真实扣费、排队时间及同镜头画质需要实测。 [中国外汇交易中心](https://www.chinamoney.com.cn/chinese/bkccpr/index.html?tab=2)

## 优先顺序

| 顺序 | 用途 | API | 建议预算 | 支持规格 |
| --- | --- | --- | --- | --- |
| 基线 | 普通分镜首帧生视频 | 百炼 Wan 2.6 I2V Flash | 无声 720p ¥0.15/秒，1080p ¥0.25/秒 | 2–15 秒，30 fps，图生 |
| 1 | 平价多图或视频参考 | 百炼 Wan 2.6 R2V Flash | 无声 720p ¥0.15/计费秒，1080p ¥0.25/计费秒 | 2–10 秒，30 fps；720×1280 或 1080×1920 竖屏 |
| 2 | 长镜头、首尾帧、混合参考 | 百炼 Wan 3.0 | 刊例 480/720/1080p ¥0.30/0.60/1.20；当前 7 折 ¥0.21/0.42/0.84 | 2–30 秒，30 fps，支持 9:16，原声可关 |
| 3 | 重要镜头 | 方舟 Seedance 2.5 Flash / 2.5 | 720p 约 ¥0.994 / ¥1.512 每输出秒 | 4–30 秒，24 fps；Flash 480/720p，2.5 另有 1080p、4K |
| 备选 | 多图/视频参考和原声 | MiniMax H3-Lite | 480p ¥0.16/秒，768p ¥0.26/秒，参考视频输入同单价 | 4–15 秒；前 5 张输入图免费 |
| 备选 | 复杂镜头和运动 | 可灵 4.0 Flash / 4.0 国内原厂 | 720p 无视频输入 ¥0.60 / ¥1.00 每输出秒 | Flash 3–20 秒、720p；4.0 至 30 秒，720/1080p、原生 4K |
| 对照 | 新的海外平价首帧生视频 | xAI Grok Imagine Video 1.5 Lite | 720p 约 ¥0.201/秒，另约 ¥0.067/输入图 | 1–15 秒，480/720/1080p，1080p 上采样，原声可关 |
| 对照 | 低价 1080p 及高分辨率备选 | Google Gemini Omni 1.2 Flash | 720/1080p/4K 输出约 ¥0.466/0.700/1.399 每秒，另收输入和文本输出 | 3–15 秒，首尾帧 3–10 秒，16:9/9:16，于 11 月 5 日正式开放 |

[百炼 Wan 2.6 I2V 价](https://help.aliyun.com/zh/model-studio/wan2-6-i2v-flash) [Wan 2.6 R2V Flash 价](https://help.aliyun.com/zh/model-studio/wan2-6-r2v-flash) [R2V API](https://help.aliyun.com/zh/model-studio/legacy-wan-reference-to-video-api-reference) [百炼汇总价](https://help.aliyun.com/zh/model-studio/model-pricing) [Wan 3.0 API](https://help.aliyun.com/zh/model-studio/wan3-video-generation-guide) [方舟定价](https://docs.volcengine.com/docs/ark/model-pricing?lang=zh&redirect=1) [方舟 API](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh&redirect=1) [MiniMax 国内价](https://platform.minimax.cn/docs/pricing/overview) [国内可灵价格，切换额度](https://klingai.com/document-api/pricing/base/video) [可灵更新](https://kling.ai/document-api/updates/api) [xAI 价格](https://docs.x.ai/developers/models/grok-imagine-video-1.5-lite) [xAI 规格](https://docs.x.ai/developers/model-capabilities/video/generation) [Google 定价](https://cloud.google.com/model-garden/pricing) [Google 规格](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/omni-1-2-flash)

- **Wan 2.6 R2V Flash** 的首选用法是多图参考，只按输出秒付费。参考视频还计输入时长，最多加 5 秒。720p 无声生成 5 秒，纯图片参考 ¥0.75，另带 5 秒参考视频 ¥1.50。对照现有 Wan 2.6 R2V，纯图片参考 5 秒是 ¥3.00。 [百炼计费](https://help.aliyun.com/zh/model-studio/model-pricing)
- **Wan 3.0** 的 7 折价适合近期试片，长期预算可按刊例。720p 输出 5 秒，纯首帧 ¥3.00，带 5 秒参考视频 ¥6.00。当前活动价为 ¥2.10 和 ¥4.20。输入加输出最多 30 秒。 [百炼计费](https://help.aliyun.com/zh/model-studio/model-pricing) [API 规格](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)
- **Seedance 2.5 Flash** 适合先试重要镜头。官方 720p、16:9、输出 5 秒的无输入视频估价为 ¥4.97，2.5 为 ¥7.56。有 2–30 秒输入视频时，两档示例分别为 ¥5.44–21.17 和 ¥8.16–31.75。2.5 Flash 最高 720p，2.5 的 1080p 为 1920×1080 或 1080×1920，4K 为 3840×2160 或 2160×3840。原厂开通条件需看余额或资源包。 [计费及样例](https://docs.volcengine.com/docs/ark/model-pricing?lang=zh&redirect=1) [模型指南](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=zh) [像素和时长](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh&redirect=1)
- **Wan 2.7 全球低价** 值得验证。公开价 720p ¥0.086012、1080p ¥0.143353 每输出秒。模型页写东京全球，汇总价的部分全球档列在新加坡章节。应先核工作空间接入点、模型可用性和一笔最小样本账单，再把它纳入长期成本。北京首帧价是 ¥0.60/¥1.00。 [Wan 2.7 模型页](https://help.aliyun.com/zh/model-studio/wan2-7-i2v) [百炼定价](https://help.aliyun.com/zh/model-studio/model-pricing)
- **可灵 4.0 Flash** 是可灵 4.x 里适合高频使用的档位。国内 720p 输出 5 秒，纯图或首帧 ¥3，带 5 秒视频参考 ¥4，带 10 秒视频参考 ¥6。国际价页分别列无输入视频 $0.094/输出秒和有输入视频 $0.063/计费秒。 [国内可灵价](https://klingai.com/document-api/pricing/base/video) [国际明细](https://kling.ai/document-api/pricing/base/video.md)
- **其他近期候选**。Vidu Q4 Preview 国内 540/720/1080p ¥0.28125/0.59375/0.75 每秒，3–16 秒；PixVerse V6 Max 原厂 720p 无声 11 Credits/秒，约 ¥0.328，1–15 秒；LTX-2.3 Fast 720p 约 ¥0.201/秒，24/25 fps 可选 6 至 20 的偶数秒，2.5 Fast 同档约 ¥0.604/秒。作为少数难镜头的备选，从同条件复跑和采用率判断价值。 [Vidu 价格](https://platform.vidu.cn/docs/overview/pricing) [PixVerse 价格](https://docs.platform.pixverse.ai/pixverse-api-pricing-2394995m0) [PixVerse 时长](https://docs.platform.pixverse.ai/model-capability-map-2394982m0) [LTX 价格](https://docs.ltx.io/pricing/) [LTX-2.3 规格](https://docs.ltx.io/models/ltx-2-3/)

## 对项目的影响

现有视频模型注册表已有百炼 Wan 2.6 I2V Flash / R2V、MiniMax H3 系列、Seedance 2.0 / 2.5 及可灵 3.0。R2V Flash 可以从当前百炼参考素材链路扩展，仍需落实独立模型契约和音轨参数。Wan 3.0 要处理新的 `input.media` 及输入时长计费。Seedance 2.5 Flash 要加模型，并按方舟规格检测不同分辨率和时长。当前 Seedance 注册表仍把上限写为 15 秒，2.5 原厂允许的 30 秒需要端到端校验。可灵 4.x 使用新路径及请求结构，应单独建路径验证。 [百炼模型契约](../../src/wanVideoModels.ts) [视频模型注册表](../../src/worker/videoProviderCatalog.ts) [视频 Worker](../../src/worker/officialVideoProvider.ts) [可灵 API 示例](https://kling.ai/document-api/api/usage-guide/kling-4-0)

优先用同一批 10 个真实镜头对比，覆盖静物、人物、明显运动和多素材参考。逐项记录单次账单、候选采用率和采用的成片秒数。保留现有口播、图片和音轨处理流程。

## 月费用示例

假设每月 100 条成片，每条采用 15 秒 AI 视频，以每镜 5 秒计、每镜平均付费生成两次。样例纯图输入，按公开单价且无附加费。画面增加到 30 秒或平均需要 4 次付费生成时，对应预算各自翻倍。实际逐镜要按模型允许的秒数向上选档。

| 路线 | 每条成片视频费 | 每月 |
| --- | ---: | ---: |
| 全用 Wan 2.6 I2V Flash 720p | ¥4.50 | ¥450 |
| 80% Wan 2.6 I2V Flash、15% Wan 3.0、5% Seedance 2.5 | ¥8.57 | ¥856.80 |
| 全用 MiniMax H3 Lite 768p | ¥7.80 | ¥780 |
| 全用 Wan 3.0 720p 刊例 | ¥18.00 | ¥1,800 |
| 全用 Seedance 2.5 Flash 720p 示例价 | ¥29.82 | ¥2,982 |

短镜头和废稿会放大成本。例如最终只采用 2.5 秒，Seedance 的最短 4 秒会逐次计费。应比较总视频账单除以最终采用的画面秒数，包含剪掉的余量和已经付费的废稿。 [方舟时长和计费](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh&redirect=1)

## 补充调查范围

- 聚合样例覆盖 fal、WaveSpeed、Runway、APIMart、Kie.ai、Replicate 以及腾讯 TokenHub/MPS。APIMart Gold 的 Seedance 2.0 Mini 720p 约 ¥0.262/秒，Wan 3.0 720p 约 ¥0.442/秒。两条都是会员价，按渠道计费、鉴权、任务回执和账单独立验收。 [APIMart 视频价](https://apimart.ai/model/video) [Seedance Mini 会员价](https://apimart.ai/model/doubao-seedance-2-0-mini) [WaveSpeed 可灵价](https://wavespeed.ai/blog/video-model-access/kling-4-0-flash/) [Kie.ai 可灵价](https://kie.ai/kling-4-0) [Runway 价](https://docs.dev.runwayml.com/guides/pricing/)
- SkyReels V4 原厂图生、参考生已开放。720p 无视频输入的 Fast / Standard 约 ¥0.738/¥0.940 每秒，参考生通常 3–15 秒，与参考视频跟随的模式最多 10 秒。FLUX 3 Max 可作为近期画质对照，fal 的 720p 限时价约 ¥0.742/秒，刊例约 ¥1.141，支持 5–20 秒和 1080p/2K/4K 上采样。 [SkyReels 价表](https://www.skyreels.ai/dev/pricing) [SkyReels 规格](https://www.skyreels.ai/dev/document) [fal 价表](https://fal.ai/models/blackforestlabs/flux-3-max/image-to-video) [fal 规格](https://fal.ai/models/blackforestlabs/flux-3-max/image-to-video/api)
- Luma Ray3.2 API 有公开积分用量，但货币兑换随合同或账户计划。Krea、Replicate 部分动态费率和 HiDream 的相应档位缺少可复核的公开报价，留待下轮更新。Sora 2 原厂 Videos API 已于 9 月 24 日退役。 [Luma 计费](https://docs.agents.lumalabs.ai/guides/pricing/) [Luma 账户换算](https://docs.agents.lumalabs.ai/guides/usage/) [Krea API](https://www.krea.ai/app/api/pricing) [Replicate 模型目录](https://replicate.com/collections/video-editing) [HiDream API](https://hidreamai.com/docs/hidream_o/video/video_request.html) [OpenAI 退役公告](https://developers.openai.com/api/docs/deprecations)

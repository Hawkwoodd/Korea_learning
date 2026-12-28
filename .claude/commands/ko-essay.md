---
description: 保存韩语作文，可选让 DeepSeek 批改（会先问你要不要批改）
argument-hint: 作文内容/文件路径 | review <作文id> | list
---

用户在对话里练习韩语写作。参数：$ARGUMENTS

情况 A：用户提供了作文内容（或文件路径）
1. 先问清作文题目（用户没说就用“未命名作文”）。
2. 保存作文（不调用 AI）：`node scripts/ko.mjs essay add --title "<题目>" --text "<原文>" --yes`
   - 原文很长或含换行时，先把原文写入临时文件，再用 `--file <临时文件路径>` 保存，避免 shell 转义问题。
   - 从输出里记下作文 id（e_ 开头）。
3. 问用户：“要现在批改吗？（会调用一次 DeepSeek，大约几分钱以内）”。**用户同意才批改**；不同意就到此为止，不要调用 AI。
4. 用户同意时运行：`node scripts/ko.mjs essay review <id> --json`，然后把结果用清晰的中文分块展示：
   - 得分、总评
   - 逐条错误：原句 → 修改（类型），以及原因
   - 修改后的全文
   - 做得好的地方、下次重点
   展示时照抄 JSON 里的韩语原文，不要自行改写。

情况 B：参数是 `review <id>` → 直接运行 `node scripts/ko.mjs essay review <id> --json` 并按上面格式展示。

情况 C：参数是 `list` 或为空 → 运行 `node scripts/ko.mjs essay list` 展示作文列表，问用户要批改哪一篇。

如果脚本提示 DEEPSEEK_API_KEY 未配置：告诉用户按 README 把 key 填进 `.dev.vars`，不要向用户索要 key。

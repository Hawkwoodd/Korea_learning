---
description: 添加韩语语法点到语法库，并给出日常高频的相关语法建议
argument-hint: <语法点> [更多...]
---

用户想添加语法点：$ARGUMENTS

步骤：
1. 若 $ARGUMENTS 为空，先问用户要添加哪些语法点。
2. 在项目根目录执行：`node scripts/ko.mjs grammar add "<语法点>" --yes`
3. 用中文展示语法卡：意思、接续、例句、注意点；并列出“相关高频语法建议”。
4. 问用户有没有想加入的相关语法，用户确认的再用同样命令添加（每个语法点单独调用一次）。
5. 如果提示 DEEPSEEK_API_KEY 未配置，按 README 指引，不要向用户索要 key。
6. 语法抽查 agent 在阶段 3 实现；目前用户想看语法库可以用 `node scripts/ko.mjs grammar list`。

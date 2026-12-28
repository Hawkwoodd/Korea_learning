---
description: 用记忆曲线抽查单词（Claude 在对话里出题，并按记忆曲线记录结果）
argument-hint: [due|wrong|all|new|hard|random] [题量]
---

用户想在对话里做单词测试。参数：$ARGUMENTS

步骤：
1. 确定范围 scope 和题量 limit：默认 `due`、20 题。用户说“错词”用 `wrong`，“全部”用 `all`，“新词”用 `new`，“难词”用 `hard`。
2. 运行 `node scripts/ko.mjs queue --scope <scope> --limit <题量>` 获取题目 JSON。
   - 如果输出 `[]`：若 scope 是 `due`，告诉用户今天没有到期单词，并改用 `--scope all` 或 `--scope wrong` 试一次；若整个词库为空，提示用 `/ko-word` 先加词。
3. 逐题考察（每次只出一题，等用户回答后再继续下一题）：
   - 韩→中、中→韩交替出题。韩→中只显示韩语单词（不显示词性和释义）；中→韩只显示 `meaning_zh` 和词性（不显示韩语）。
   - 用户回答后对照 `meaning_zh`（韩→中）或 `korean`（中→韩）判断：意思基本对就算对；错了或缺漏就给出正确答案，并带上例句（`examples[0]`）和 `notes`。
   - 请用户确认评分档位：0 忘了 / 1 模糊 / 2 记得 / 3 简单。用户没指定时，按判断先给建议（错→0，对但不熟→2，脱口而出→3）再让用户确认或直接采用。
   - 记录结果：`node scripts/ko.mjs record <题目id> <grade> --ms <思考毫秒数> --direction <ko2zh|zh2ko> --scope <scope>`
   - 思考毫秒数按出题到用户回答的实际时间估算（至少 1000）。
4. 全部结束后，运行 `node scripts/ko.mjs session add --type word_quiz --scope <scope> --seconds <本次用时秒> --items <题数> --correct <答对数>` 记录学习时长。
5. 用中文给出简短总结：正确率、答错的词列表、建议接下来复习的范围。不要编造数据，数值以脚本输出为准。

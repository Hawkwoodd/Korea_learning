# Korea_learning

一个韩语学习辅助工具：单词 SRS 复习、作文保存与批改、语法查询、AI 对话和学习统计。

## 功能

- **单词**：查词、加入词库、按记忆曲线（简化 SM-2）安排复习测试
- **作文**：保存作文，按需调用 AI 批改
- **语法**：语法查询与语法库
- **AI 聊天**：语法辨析、词汇辨析、翻译、改写等
- **统计**：学习时长、正确率、错词排行

## 技术栈

- 本地 CLI：Node.js（零第三方依赖），数据存放在 `data/*.json`
- 手机端：Cloudflare Worker + D1 + PWA（`public/`，无构建步骤）
- AI：DeepSeek API

## 目录结构

```
scripts/        本地 CLI 和工具脚本
public/         手机端 PWA 页面
worker/         Cloudflare Worker API
migrations/     D1 数据库迁移
tests/          单元测试
data/           本地学习数据（已 gitignore）
```

## 快速开始

1. 安装 Node.js 18+
2. 复制 `.dev.vars.example` 为 `.dev.vars`，填入 DeepSeek API key
3. 运行命令，例如：

```
node scripts/ko.mjs lookup 먹다
node scripts/ko.mjs add 먹다
node scripts/ko.mjs quiz
node scripts/ko.mjs stats
```

## 测试

```
node --test tests/
```

更多命令与部署说明见 `CLAUDE.md`。

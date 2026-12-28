# Korea_learning — 韩语学习辅助工具

项目目标：用最低成本辅助初级韩语学习：单词 SRS、作文批改、语法、学习统计。用户是初级韩语学习者，中文母语。

## 当前阶段
阶段 0：本地 CLI（Node，零第三方依赖）+ Claude Code 命令。数据存放在 `data/*.json`。
阶段 1（Cloudflare Worker + D1 + iPhone PWA）已上线：`worker/index.mjs`（API + 鉴权 + DeepSeek 调用）、`public/`（PWA 页面，无构建步骤）、`wrangler.toml`（D1 绑定 `DB`、静态资产绑定 `ASSETS`，`run_worker_first = ["/api/*"]`）。线上地址保存在本地 `.dev.vars` 的 `WORKER_URL`（不要写进仓库/文档/代码）。D1 表结构见 `migrations/0001_init.sql`，与 `data/*.json` 保持同步（`tests/schema.test.mjs` 校验）。AI prompt 与结果归一化在 `scripts/lib/prompts-core.mjs`，本地 CLI（`prompts.mjs`）和 Worker 共用。Worker 还提供 `/api/chat`（AI 聊天：无状态，历史由前端内存保存并随请求传入，不写入 D1；返回 `{ reply, words, grammars }` 候选，前端点候选后分别走 `/api/lookup`+`/api/words`（source=`AI 聊天`）或 `/api/grammars` 入库）。手机端「更多 → 语法查询」只保留查询，不再有加入按钮和语法库列表。手机端数据以 D1 为准，与本地 `data/*.json` 暂不同步（阶段 4）。

## 常用命令
- `node scripts/ko.mjs lookup <词...> [--json] [--add]` 查词（标准词/变形/网络用语）：`--json` 只查不存；`--add` 才加入词库
- `node scripts/ko.mjs add <单词...> [--yes]` 添加单词（DeepSeek 自动补全）
- `node scripts/ko.mjs quiz [--scope due|all|wrong|new|hard|random] [--limit N]` 终端交互测试（需要真终端，不要用非交互 Bash 调用）
- `node scripts/ko.mjs queue --scope ... --limit ...` 输出题目 JSON；`record <id> <0-3>` 记录结果（供对话内测试）
- `node scripts/ko.mjs essay add --text "..." --yes` / `essay review <id> --json` / `essay list`
- `node scripts/ko.mjs grammar lookup <语法点或句子...> [--json] [--add]` 语法查询（语法点或一句话 → 找出语法点）：`--json` 只查不存；`--add` 才加入语法库
- `node scripts/ko.mjs grammar add <语法点> --yes` / `grammar list`
- `node scripts/ko.mjs stats` / `export`
- `node --test tests/` 跑单元测试
- `node scripts/wrangler.mjs <子命令>` 代替 `npx wrangler`（凭据保存在项目 `.config/`，不要用裸 `npx wrangler`）
- `node scripts/wrangler.mjs deploy` 部署 Worker + 静态页面；`d1 execute` 的 SQL 含空格时用 `--file xxx.sql`（`--command` 会被 shell 拆参）
- `node scripts/set-passcode.mjs [新口令]` 修改手机登录口令（写入 .dev.vars → 上传 Worker secret → 线上验证；不打印口令）
- `node scripts/import-bulk.mjs [--dry-run] [--words-only|--grammar-only] [--file words.txt]` 批量导入 words.txt（어휘/문법 分区）到云端词库/语法库；文本修正表在脚本顶部（TEXT_FIXES/TOKEN_FIXES/SKIP_TOKENS），报告写到 `backup/import-report-*.json`
- `node scripts/gen-icon.mjs` 重新生成 PWA 图标（public/icon-*.png）

## 规则
- 数据文件在 `data/`，结构变更时同步更新 README 和 `tests/`。
- `.dev.vars` 含 DeepSeek API key、登录口令 `APP_PASSCODE`、线上地址 `WORKER_URL`：绝不提交、绝不打印到输出（上线部署时经管道传给 wrangler 除外）、绝不写进文档/代码。Worker secrets 用 `wrangler secret put` 上传。
- 不要把线上 Worker 地址（`*.workers.dev`）、账号信息写进任何需要提交的文件；脚本需要地址时从 `.dev.vars` 的 `WORKER_URL` 读取。`words.txt` 和 `data/` 是个人学习数据，已被 `.gitignore` 忽略，不要提交。
- 手机端 PWA（`public/`）只能把登录口令放 `sessionStorage`，不得用 `localStorage`/IndexedDB 持久化任何数据（保持手机干净）。
- 改动 `scripts/lib/prompts-core.mjs` 会同时影响本地 CLI 和线上 Worker，改完要跑 `node --test tests/` 并部署。
- 记忆曲线（简化 SM-2）必须保持纯代码实现，不调用 AI。
- 新增 AI 调用前先向用户确认成本（DeepSeek 按 token 计费）。
- 修改 `scripts/lib/srs.mjs` 逻辑必须补测试并跑 `node --test tests/`。
- 在非交互环境调用 CLI 时加上 `--yes` / `--json`，避免交互式 readline 卡住。

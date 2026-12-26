# AGENTS.md

本项目是洛雪音乐源仓库，包含多个音乐源的 JS 文件。

## 项目结构

- `allinone/` - 本仓库自营合集音源，对用户展示为「仓库音源整合」（`source.json` 元数据、`src/` Provider 与调度器源码、`build.js` 生成版本文件）
- `archive/` - 已归档的失效音源（仅留档，不再维护，请勿导入）
- `changqing/` - 长青 SVIP 音源
- `fish/` - fish_music 音源
- `flower/` - 野花源
- `grass/` - Grass 源
- `helloworld/` - hello world 聚合音源
- `huanyin/` - 幻音音源
- `huibq/` - Huibq 源
- `hyw/` - HYWmusic 公益版
- `jiexiang/` - 杰翔聚合音源
- `juhe/` - 聚合 API 源
- `lx/` - 洛雪官方源
- `qdy/` - 全豆要聚合音源
- `xinghai/` - 星海源
- `yuningxi/` - lx-玉宁熙-Pro 音源
- `CreateLatest.py` - 更新 latest.js 的脚本
- `probe.py` - 音源可用性探测脚本（本地打印表格，`--svg` 时生成报告图片）
- `build_site.py` - 生成官网音源数据 `site/data.js` 并同步 `site/src/` 的脚本
- `tools/playback-probe/` - 只读播控探测工具（`extract_lx_data.py` 夹具提取、`probe.mjs` Provider 榜/整脚本探测）
- `site/` - 官网静态站点（`index.html`、生成的 `data.js` 与 `src/`），可直接部署到 Cloudflare Pages
- `design-demos/` - 官网设计原型与设计记录（仅作参考，不参与部署）
- `health-status` 分支 - 数据分支（orphan），仅存放 `status.svg` 报告与 `health-state.json` 探测状态

## 命令

### 更新 latest.js

```bash
python CreateLatest.py
```

将各源的版本文件复制为 latest.js。

### 运行可用性探测

```bash
python probe.py                  # 只在标准输出打印表格
python probe.py --svg status.svg # 额外把报告写成 SVG 图片
```

- 仅用标准库，静态提取自有上游主机与接口路径，不执行音源脚本
- 目标筛选：平台官方域名、代码托管与分享链接等噪声不探测；某主机只有唯一一个无 query 的非根路径时优先探测该路径，否则用根路径，接口路径非 2xx 时回退根路径取更好的结果
- 整轮探测有固定总预算（默认 8 秒）与并发上限（默认 16）；TLS 证书异常会关闭校验重试，https 失败会回退 `http://`；域名不存在（NXDOMAIN）直接判失效，其余失败沿用连续两轮滞后判定
- 探测状态读写在 `.health-state.json`（本地生成，已在 `.gitignore` 中），每个主机记录连续失败计数、状态与最后错误类型
- 脚本不修改 `README.md`；CI 只在状态变化时把报告与状态推送到 `health-status` 分支，`README.md` 以固定链接引用该图片

### 运行探测测试

```bash
python -m unittest discover -s tests
node --test "allinone/tests/*.test.js" "tools/playback-probe/tests/*.test.mjs"
```

核心用例使用标准库 `unittest` 与 Node 内置 `node:test` + 本地 mock HTTP 服务，不访问外网。

### 构建聚合音源

```bash
node allinone/build.js
python CreateLatest.py
```

- `node allinone/build.js` 由 `allinone/source.json` 与 `allinone/src/` 生成单个自包含的 `allinone/<version>.js`（无 `require`/`import`，含 `@preserve` 头部）；不要手工编辑生成文件
- 版本号变更需同步 `CreateLatest.py` 的 `VERSIONS`，再由 `CreateLatest.py` 生成 `latest.js`
- Provider 池与调度实现说明见 `allinone/src/`，探测命令与输出字段见 `tools/playback-probe/README.md`

### 运行播控探测（只读本机洛雪数据）

```bash
python tools/playback-probe/extract_lx_data.py --out ./fixture.json
node tools/playback-probe/probe.mjs --mode=provider --fixtures ./fixture.json --quality 320k --rounds 2
node tools/playback-probe/probe.mjs --mode=script --fixtures ./fixture.json --quality 320k --rounds 2
```

- 只读读取本机洛雪 `LxDatas`（`user_api.json`、`lx.data.db`），不会修改洛雪配置或数据；结果默认写入系统临时目录，不自动提交
- 真实播控探测由显式命令触发，不并入 `probe.py` 的每日主机探测工作流；参数与输出字段见 `tools/playback-probe/README.md`

### 生成官网数据

```bash
python build_site.py
```

- 扫描根级 `*/latest.js` 头部 `@name` / `@version` / `@author`，合并 `build_site.py` 中的中英文显示名与作者覆盖表，生成 `site/data.js`
- 同时把根级 `*/latest.js` 复制到 `site/src/<目录>/latest.js`（清理已不存在的音源目录），供 `站点域名/src/<目录>/latest.js` 在线导入；官网的「本站链接」按当前访问域名拼接该路径
- 状态快照按 `--state <文件>` → 本地 `.health-state.json` → `git show origin/health-status:health-state.json` → 全部 `na` 回退；可用 `--no-git` 跳过分支读取
- 页面加载时会请求 `health-status` 分支的 `health-state.json` 刷新最新状态；请求失败或超时则保留 `site/data.js` 快照并显示其时间
- 未登记在覆盖表内的新音源会回退使用头部 `@name` 与目录 ID，不会从官网消失

### 部署官网

官网可直接托管到 Cloudflare Pages：

- 构建命令：留空
- 构建输出目录：`site`
- 修改音源或需要刷新快照后，在仓库根目录运行 `python build_site.py` 并提交 `site/data.js` 与 `site/src/`
- 官网不依赖 `design-demos/`、Node 或前端构建工具；图标沿用页面 brand 三柱标记：`site/favicon.svg`、`site/apple-touch-icon.png`、`site/icon-192.png`、`site/icon-512.png`、`site/icon-maskable-512.png`，PWA 声明为 `site/manifest.json`

### 添加新版本

1. 将新版本 JS 文件放入对应源目录（如 `xinghai/3.2.22.js`）；文件名取自该文件头部 `@version` 去掉前导 `v`，上游随包文件名不作依据（如上游 `星海音乐源 v2.3.17.js` 的 `@version` 为 `v3.2.17`，入库名为 `3.2.17.js`）
2. 编辑 `CreateLatest.py`，更新 `VERSIONS` 字典中的版本号
3. 运行 `python CreateLatest.py`

### 新增音源

1. 完成"添加新版本"的三个步骤
2. 在 `README.md` 的"在线导入"章节按音源名字母升序插入对应小节，格式为：小节标题上方添加显式锚点 `<a id="<目录名>"></a>`（锚点名与音源目录名一致，供"在线导入"章节内部跳转；可用性报告为图片，不依赖锚点），小节内含两个独立代码块（第一个为原始链接、第二个为加速链接，含义见章节开头说明）
3. 运行 `python build_site.py` 更新 `site/data.js` 与 `site/src/`；如需补充英文显示名或作者展示名，在 `build_site.py` 的 `SOURCE_META` 中加入对应覆盖项

## 代码风格

### JS 文件规范

- 文件头部必须包含注释块，包含：
  - `@name` - 音源名称
  - `@description` - 描述和版本信息
  - `@version` - 版本号
  - `@author` - 作者
  - `@homepage` - 主页（可选）
  - `@repository` - 仓库地址（可选）
  - `@netease` / `@tencent` - 平台标识（可选）

示例：
```javascript
/*!
 * @name 星海音乐源
 * @description v3.2.22
 * @version v3.2.22
 * @author 万去了了 / 科学大魔王
 * @homepage https://zddyr.top/
 * @netease MUSIC_U=;
 * @tencent ts_last=y.qq.com/n/ryqq/album;
 * @preserve
 */
```

- `@preserve` 标记表示保留注释，防止被压缩工具移除

### Python 脚本规范

- 使用 Python 3
- 遵循 PEP 8 风格指南
- 使用类型提示（PEP 484）
- 注释使用中文

### 版本命名

- 使用语义化版本号（如 `1.2.0`, `4`）
- 版本号对应文件名（如 `1.2.0.js`）
- latest.js 始终指向当前最新版本

### Git 提交

- 标题格式为 `<type>: <中文描述>`，类型与描述之间用半角冒号加一个空格，描述使用中文
- 允许的类型：`feat`、`fix`、`docs`、`chore`、`refactor`、`perf`、`ci`、`build`、`test`、`style`
- 场景映射：新增音源用 `feat`；音源版本更新用 `chore`；修复缺陷用 `fix`；README、规格等文档改动用 `docs`；GitHub Actions 工作流改动用 `ci`
- 标题保持单行，不以句号等句末标点结尾；不使用 `[源名]` 前缀，也不要只写描述而省略类型
- 需要说明原因或影响范围时，在标题下方补正文；正文非必填
- 完整判定条件以本地 OpenSpec 工作区的 `commit-conventions` 规格为准（`openspec/` 未纳入版本跟踪，规则要点以本节为准）

示例：`feat: 新增星澜音源`、`fix: 修复 flower/grass 探测失真`、`docs: 更新 README 数据来源`、`chore: 更新 xinghai 到 v3.2.18`、`ci: 调整健康检查工作流`

反例：`Add xinglan source`、`[xinglan] 更新到 v4.0.2`、`feat 新增音源`、`feat：新增音源`

## 注意事项

- JS 文件通常是混淆或压缩后的代码，无需手动编辑
- 如需更新源，请从上游项目获取最新版本
- 保持各源目录结构一致

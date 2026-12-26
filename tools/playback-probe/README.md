# 播控探测工具（playback-probe）

用于对仓库音源脚本或 `allinone` 的 Provider 注册表做真实取链探测：多曲目、多轮、指定音质，校验返回链接是否真的能播放并按平台输出 Provider 榜。它不是 `probe.py` 的主机可达性检查，也不会进入每日健康检查工作流。

## 只读边界

- 只读取本机洛雪桌面 `LxDatas` 下的 `user_api.json`（支持 `gz_` 前缀 Base64+zlib 解码脚本）与 `lx.data.db`（sqlite 只读 URI）；
- 不会修改 `config_v2.json`、`user_api.json`、`lx.data.db` 或任何洛雪配置；
- 真实探测结果默认写入系统临时目录（`--out` 可指定路径），不自动提交仓库；
- 自动化测试只使用本地 mock HTTP 服务与固定夹具，不访问外网。

## 命令

```bash
# 1) 生成夹具（只读读取本机洛雪数据；Windows 默认 %APPDATA%/lx-music-desktop/LxDatas）
python tools/playback-probe/extract_lx_data.py --out ./fixture.json

# 2) 直接探测聚合源 Provider 注册表（推荐作为 Provider 榜主来源）
node tools/playback-probe/probe.mjs --mode=provider --fixtures ./fixture.json --quality 320k --rounds 2

# 3) 整脚本黑盒探测本机已安装源（按洛雪 2.12.7 宿主契约执行并归因）
node tools/playback-probe/probe.mjs --mode=script --fixtures ./fixture.json --quality 320k --rounds 2

# 4) 也可以用仓库最新源 + 外部歌曲清单探测
node tools/playback-probe/probe.mjs --mode=script --songs ./songs.json \
  --sources xinglan,jiexiang,doubao --platforms wy,tx,kw,kg,mg

# 5) 省略 --fixtures/--songs 时自动调用提取脚本（读取本机洛雪数据）
node tools/playback-probe/probe.mjs --mode=script --lx-data "C:/Users/<user>/AppData/Roaming/lx-music-desktop/LxDatas"

node tools/playback-probe/probe.mjs --help
```

## 主要参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--mode=provider\|script` | `provider` | `provider` 直接调用 `allinone/src/providers`；`script` 在仿真宿主中执行整脚本并归因 |
| `--fixtures <file>` | - | `extract_lx_data.py` 生成的夹具（含 `scripts` 与 `songs`） |
| `--songs <file>` | - | 外部歌曲清单 JSON（平台映射 `{wy:[...]}` 或兼容夹具对象） |
| `--lx-data <dir>` | 自动定位 | 指定洛雪 `LxDatas` 目录；未提供夹具/歌曲时自动提取 |
| `--songs-per-platform <n>` | `2` | 自动提取时每平台挑选歌曲数 |
| `--platforms <a,b,c>` | `wy,tx,kw,kg,mg` | 探测平台 |
| `--sources <a,b,c>` | 夹具全部已安装源 | `script` 模式指定源名；优先匹配夹具已安装源，否则读取仓库 `<name>/latest.js` |
| `--quality <q>` | `320k` | 音质（`128k`/`320k`/`flac`/`flac24bit`） |
| `--rounds <n>` | `2` | 采样轮次 |
| `--timeout <ms>` | `10000` | 单次解析超时 |
| `--python <cmd>` | `python` | 自动提取夹具时使用的 Python 命令 |
| `--out <file>` | 系统临时目录 | 结果 JSON 输出路径；默认不写入仓库 |

## 校验与归因

- 链接校验使用 `Range: bytes=0-2047` 的短 GET（不下载整首文件），检查 200/206、音频 `content-type`、非 HTML/JSON、有效字节数；
- 结合曲目时长与 `Content-Range`/`Content-Length` 估算码率，低于音质阈值（如 128k < 80kbps、320k < 180kbps、flac < 400kbps）或文件明显过短时判为坏链；
- 若服务器忽略 Range 返回 200 且 `Content-Length` 很大，只做头部校验并立即取消响应体，避免下载整首；
- `script` 模式按请求轨迹归因：响应体精确匹配（兼容 JSON `\u0026` 转义）→ 3xx `Location` → 同主机 → 末位成功非探测请求；排除脚本自身 HEAD/直链校验请求，并记录 `matchedBy`；
- 根据最终音频域名识别跨平台同曲兜底（如 wy 结果落到酷我域名），单独列出且不计入对应平台主榜。

## 输出字段

结果 JSON 顶层包含：

- `meta`：`startedAt`、`finishedAt`、`mode`、`quality`、`rounds`、`platforms`、测试歌曲清单、夹具路径、Provider 列表；
- `results[]`：每条尝试包含 `round`、`platform`、`quality`、`songId`、`songName`、`resolveMs`、`url`、`error`、`validation`、`attribution`、`crossPlatform`、`requests`（脚本模式）；
- `summary.sources`：脚本模式下各源按平台的有效/坏链/失败/跨平台兜底统计；
- `summary.providers`：按平台的 Provider 榜（`valid`、`bad`、`failed`、`attempts`、`reqErrors`、`avgMs`、`id`）；
- `summary.crossPlatform`：按平台单列的跨平台兜底命中。

控制台同时打印摘要表与 `saved: <路径>`。

## 测试

```bash
python -m unittest tests.test_playback_probe
node --test tools/playback-probe/tests/*.test.mjs
```

自动化测试只使用本地 HTTP server 与固定夹具，不访问外网。

# 线路一接入文档（mirrorId 0 · 站长提供）

本站每条下载线路在 `data/mirror.json` 中登记，`id: 0` 即线路一，显示名「站长提供 (huang1111)」：

```json
{
  "id": 0,
  "name": "站长提供 (huang1111)",
  "baseUrl": "/data/down",
  "description": "由GitHub Actions自动更新。"
}
```

线路一没有登记 `apiVer`，本站用 plain 适配器（`js/adapters/download/plain.js`）解析它——也就是说它**没有 API**：只有一组静态 JSON 文件，挂在 `https://foldcraftlauncher.cn/data/down/` 下。第三方接入要做的，就是读这些 JSON，把里面的下载直链交给用户。

## 核心约定

| 项 | 值 |
|---|---|
| 请求方法 | `GET`（`HEAD` 亦可） |
| 鉴权 | 无 |
| 响应格式 | `application/json` |
| 缓存 | 带 `ETag` / `Last-Modified`，支持 `If-None-Match` / `If-Modified-Since` 条件请求 |
| 404 | 表示「该软件没有线路一数据」或「该条目已被清理」，按无数据处理，不要当作致命错误 |
| 文件本体 | 不经过本站服务器；JSON 中是 huang1111 网盘的公共直链，由用户浏览器直接访问 |

## 最小接入流程

以软件 id 为 N 为例，从零拿到一个可下载的文件只需要三步：

**① 取版本索引**

```text
GET https://foldcraftlauncher.cn/data/down/N/index.json
```

返回一个节点数组（结构见下节）。节点**有且只有一个**约定：数组条目要么描述「更下一层」，要么自身就是「可下载文件」。选中下层的规则是：取 `default: true` 的条目；没有这个标记就取第一条。

**② 取下一层（如果有的话）**

选中的条目可能带 `nextUrl`，指向另一份 JSON（本站根路径，以 `/` 开头，必须拼在本站域名后请求）：

```text
GET https://foldcraftlauncher.cn/data/down/N/auto/…/{版本}.json
```

重复①的选取规则，直到拿到的条目不含 `nextUrl` / `children` / `items`。

**③ 提取下载链接**

最后一份 JSON 里每个条目的 `url` 字段就是网盘公共直链，直接作为下载按钮的 `href` 即可。链接可能 302 到网盘的真实下载服务器，属于正常行为。

完整的软件 id 清单以 `data/software.json` 为准；某软件的 `data/software/{id}/detail.json` 中，线路一以 `{ "mirrorId": 0, "key": "/{id}/index.json" }` 的形式引用，`key` 拼在 `https://foldcraftlauncher.cn/data/down` 后就是入口地址。

## 数据模型

节点分两类。判断顺序与适配器实现一致（`plain.js`）：

1. 带 `children` → 分组节点，其子节点递归按同一规则处理；
2. 带 `url`（或任一别名）→ 下载叶子；
3. 其余字段组合一律忽略未知项，不要报错。

### 分组节点

| 字段 | 必有 | 说明 |
|---|---|---|
| `name` | 是 | 显示名 |
| `nextUrl` | 否 | 下层 JSON 的本站根路径 |
| `children` | 否 | 内联子节点数组，效果等同 `nextUrl` 但无需再请求 |
| `tag` | 否 | 版本 Tag；与 `name` 不同时建议展示为 `name(tag)` |
| `default` | 否 | `true` 表示默认选中 |
| `pinned` | 否 | `true` 表示置顶：固定排在最前，且不参与版本排序，也不代表最新版本 |
| `description` | 否 | 纯文本说明，不要当 HTML 渲染 |

### 下载叶子

| 字段 | 别名 | 说明 |
|---|---|---|
| `name` | `file_name` | 文件名或显示名，可能缺失 |
| `url` | `downloadUrl` / `link` / `download_link` | 下载直链，http(s) |
| `arch` | `architecture` | 架构：`all` / `arm64-v8a` / `armeabi-v7a` / `x86` / `x86_64`，可为空 |
| `size` | `size_bytes` | 字节数，可能缺失 |
| `description` | `unavailable_reason` | 说明或不可用原因 |
| `available` | — | 缺省视为 `true`；显式 `false` 时条目存在但不可下载，展示时应禁用 |
| `sha256` | `digest_sha256` / `digest` | 可选校验值 |
| `prerelease` / `published_at` / `content_type` / `asset_id` | 驼峰变体同名 | 可选扩展元数据，缺省忽略 |

别名合并逻辑与本站 `js/adapters/download/common.js` 的 `normalizeDownloadItem` 一致，照抄即可兼容未来可能加入的字段。

## 数据从哪里来

理解生成方式有助于预判字段与形态：

- **自动同步**（GitHub Actions 检测上游 Release）：版本文件路径形如 `/data/down/{id}/auto/{年}/{月}/{日}/{版本}.json`，内容只有 `name` / `arch` / `url` / `size` 四个字段；`index.json` 中对应条目带 `tag`，从新到旧排列。
- **手动维护**：条目直接以叶子数组写入，常用模板见 `data/down/模板.json`（`arch` + `url`），这类条目可能没有 `size`。

两种来源混在同一棵树里，所以**不要假设任何字段必有、层级固定**。自动同步的收录范围与配置见仓库 `scripts/auto-sync/softwares.json`。

## 实践建议

- **入口固定，路径动态**：永远从 `/data/down/{id}/index.json` 进入，不要把 `auto/…` 这类版本路径写死——旧版本可能被清理，路径会失效。
- **缓存**：数据为不定期更新，建议缓存 10–30 分钟并复用 ETag；版本文件是快照，可比索引缓存更久。
- **版本排序**：需要自行排序时按版本号中的数字分段比较（`compareVersionsDescending`），字符串比较会让 `1.10` 排到 `1.9` 前面。
- **链接安全**：直链来自外部数据，写进 `href` 前校验协议为 http(s)；JSON 内文本一律按纯文本处理。
- **域名**：把 `https://foldcraftlauncher.cn` 做成配置项，不要散落在代码里。

## fork 本站的接入方式

不自己解析时可以直接复用本站代码：

- **托管副本**：把 `data/down/{id}/` 同步进自己的仓库，`mirror.json` 保持原样。JSON 在自家域名下，根相对 `nextUrl` 天然可用，与本站行为一致。同步逻辑可参考 `.github/workflows/auto-sync.yml` 与 `scripts/auto-sync/`。
- **远程引用**：把 `baseUrl` 改为 `https://foldcraftlauncher.cn/data/down` 时必须自写适配器，把根相对的 `nextUrl` 重写为绝对地址（按入口 URL 的 origin 解析），否则会被解析到你自己的站点。

也可以完全不取数据，直接把用户引导到本站下载页 `https://foldcraftlauncher.cn/html/down.html?id={软件id}`。

## 署名与免责

- 建议标注来源「线路一 · 站长提供 (huang1111)」并链接回本站。
- 请勿将直链二次转存后收费或伪装成自有资源；下载流量由网盘承担。
- 资源版权归各软件开发者所有；本站为公益性质的资源整合站点，与 Mojang、微软及各启动器开发者无隶属关系。数据可能滞后或不完整，接入方自行校验可用性。

## FAQ

**Q：`index.json` 404 了？**
A：该软件没有线路一数据，或条目已被清理。以实际请求结果为准。

**Q：`nextUrl` 404 了？**
A：多半是没有拼本站域名。`nextUrl` 是根路径，需要 `https://foldcraftlauncher.cn` 作基址。

**Q：下载链接跳到了别的域名？**
A：网盘直链 302 到真实下载服务器，正常。

**Q：能只拿最新版吗？**
A：能。取 `default: true`（没有则第一条）的条目，只请求它的 `nextUrl`，不展开整棵树。

**Q：哪里反馈问题？**
A：[Issues](https://github.com/XiaoluoFoxington/FCL.downsite.NEW/issues/new)。

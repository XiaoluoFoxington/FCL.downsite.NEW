# MirrorId0接入文档

## 介绍

M(irror)id0，站内名称为`站长提供(huang1111)`，旧名称为`线路1`。下文简称`此线路`。

此线路是此站自己的下载线路源。使用[huang1111网盘](https://pan.huang1111.cn)提供的服务，由站长班上的一体机 ~~（别笑，这是真的，苦逼高中牲没钱，拿这个凑合凑合也不是不行）~~ 与Github Actions上的自动同步脚本定期同步。

此线路是一颗静态JSON树，没有API。没有鉴权、没有请求参数、没有响应包结构——直接`Fetch`目标文件即可，你要做的事情本质上只有两件：按路径取JSON，把里面的网盘直链交给你的用户。

本文面向想在自己的站点、客户端或工具里展示/分发此线路资源的第三方开发者。文中的URL一律使用模板形式（`{软件id}`、`{版本}` 等），示例JSON中的数值与链接均为占位内容。

## JSONs

### baseURL

```
https://foldcraftlauncher.cn
```

### `/data/software.json`

取此站所有资源的入口信息。在这里取得目标资源的`id`。

注意：此线路并没有提供全部这些资源（哪个软件有没有，看下一节的`download`数组）。

响应：

``` json
[
  {
    "id": 0,
    "name": "Fold Craft Launcher",
    "icon": "/data/software/0/icon.avif",
    "tagIds": [7, 0, 1, 11],
    "detailUrl": "/data/software/0/detail.json"
  },
  …
］
```

### `/data/software/{id}/detail.json`

取特定资源的详细信息。

如果`download`数组中出现了`"mirrorId": 0`，则说明此线路提供了这个资源。

~~其他字段我就懒得解释了，顾名思义（（（~~ ——好吧还是提两个和接入有关的：`download`数组就是"该软件 × 哪些线路"的**权威映射**，别绕过它直接猜路径（一个软件可能只收录在某几条线路上）；`key`还允许同一条线路对不同软件挂不同的路径，所以下面入口URL的拼法只是此线路的现状约定，不是协议承诺。

``` json
{
  "info": [
    {
      "name": "官方网站",
      "href": "https://FCL-Team.github.io/"
    },
    {
      "name": "Github",
      "href": "https://github.com/FCL-Team/foldcraftlauncher/"
    }
  ],
  "intro": [
    {
      "title": "GH-README",
      "url": "https://raw.githubusercontent.com/FCL-Team/FoldCraftLauncher/refs/heads/main",
      "file": "/README.md",
      "type": "md"
    },
    {
      "title": "介绍",
      "url": "/data/software/0",
      "file": "/intro.html",
      "type": "html"
    }
  ],
  "releaseHistoryUrl": "https://api.github.com/repos/FCL-Team/FoldCraftLauncher/releases",
  "download": [
    {
      "mirrorId": 0,
      "key": "/0/index.json"
    },
    {
      "mirrorId": 1,
      "key": "/api/public/v1/projects/FoldCraftLauncher/assets"
    },
  …
  ],
  "OSRequest": [
    {
      "osName": "Android",
      "osVersion": "7"
    }
  ]
}
```

### `/data/down/{软件id}/index.json`

此线路自己的入口（版本目录）。URL由`data/mirror.json`里的线路登记拼出来：

```json
{
  "id": 0,
  "name": "站长提供 (huang1111)",
  "baseUrl": "/data/down",
  "description": "由GitHub Actions自动更新。",
  "contributeId": [0]
}
```

注意它**没有`apiVer`字段**——这是本站适配器体系的路由键，缺省意味着走通用兼容适配器（plain），这也正是此线路数据形态比较"自由"的根源（下文会展开）。`contributeId`指向`data/contribute.json`里的贡献者条目，仅用于「关于网站」页的线路署名，与接入无关。

本站前端的拼接规则是：`最终URL = baseUrl去掉末尾斜杠 + "/" + key去掉开头斜杠`。套进来就是：

```text
https://foldcraftlauncher.cn/data/down/{软件id}/index.json
```

此线路是三层结构：

```text
https://foldcraftlauncher.cn/data/down/{软件id}/index.json          ← 入口（版本目录）
        │  条目的 nextUrl
        ▼
https://foldcraftlauncher.cn/data/down/{软件id}/auto/{年}/{月}/{日}/{版本名}.json   ← 版本文件（资产清单）
        │  叶子的 url
        ▼
https://pan.huang1111.cn/f/{分享码}/{文件名}.apk                    ← 网盘直链
```

- **入口**：每个软件一份`index.json`，是一个数组，每项代表一个可选项（置顶的特殊条目或一个版本），通过`nextUrl`指向下一级JSON。
- **版本文件**：每个版本一份JSON，是一个数组，每项代表该版本的一个可下载文件（通常按架构拆分），内含网盘直链。
- **直链**：最终下载地址，指向站长的第三方网盘域名（`pan.huang1111.cn`），不在此站域名下。

#### 为什么是"静态JSON树"而不是API

本站本身是一个纯静态站点，没有后端服务可以承接查询请求。数据的生成方是本站的自动同步流程（GitHub Actions定期把上游Release同步到网盘，再把结果写成JSON提交进仓库）——生成侧最自然的输出就是"一个版本一个文件、一个软件一个目录"的静态树。静态托管免费、可缓存、不怕流量，代价是没有查询能力：你没法问"给我最新版本"，只能拉整份目录自己挑。

这个设计还带来一个对第三方非常友好的性质：**目录结构对前端透明**。站内所有跨级引用都走条目里的`nextUrl`字段，前端只是"拿到一个条目 → 请求它的nextUrl → 渲染下一层"，完全不关心路径长什么样。所以历史上目录组织变过（见下文"目录形态"），前端一行代码都不用改——你接入时也应当这样做：**只跟随`nextUrl`，永远不要自己拼路径**。

#### 最小接入流程

四步：

1. **发现**（可选）：请求`https://foldcraftlauncher.cn/data/software.json`，或直接读某个软件的`/data/software/{软件id}/detail.json`，确认`download`数组里有`mirrorId: 0`的条目。
2. **拉目录**：请求`https://foldcraftlauncher.cn/data/down/{软件id}/index.json`，得到版本目录数组。
3. **选条目**：取`default: true`的条目（本站语义：数据生产端标记的"最新版本"）；没有就取第一个非`pinned`条目。取其`nextUrl`（站点相对路径，需要拼上站点origin）。
4. **拉清单**：请求`https://foldcraftlauncher.cn{nextUrl}`，得到文件数组；把每项的直链交给用户。

伪代码：

```js
const SITE = "https://foldcraftlauncher.cn";

const index = await (await fetch(`${SITE}/data/down/${softwareId}/index.json`)).json();
const picked = index.find((e) => e.default === true) ?? index.find((e) => !e.pinned && e.nextUrl);
if (!picked?.nextUrl) throw new Error("目录里没有可用的版本条目");

const files = await (await fetch(SITE + picked.nextUrl)).json();
for (const file of files) {
  const url = file.downloadUrl || file.url || file.link || file.download_link;
  if (!url) continue; // 没有直链的条目无法交给用户
  // 展示 file.arch / file.name / file.size，把 url 交给用户
}
```

只想要"最新版本直链"的接入方，到这里就完成了。想做得更好，继续读下面的数据模型与处理规则。

#### index条目字段表

index.json是一个数组，每项是一个**分组节点**——要么是置顶的特殊条目，要么是一个版本：

```json
[
  {
    "name": "（示例）某个特殊历史版本",
    "nextUrl": "/data/down/{软件id}/{特殊条目}.json",
    "description": "这是……（可选说明）",
    "pinned": true
  },
  {
    "name": "{发布标题}",
    "nextUrl": "/data/down/{软件id}/auto/{年}/{月}/{日}/{版本名}.json",
    "tag": "{版本}",
    "default": true
  }
]
```

| 字段 | 必有 | 类型 | 说明 |
|---|---|---|---|
| `name` | 是 | string | 展示名。自动条目是上游Release的**标题**（缺失时回退为版本号），手动条目是任意文本。**它不是版本号**，版本号看`tag` |
| `nextUrl` | 通常有 | string | 下一级JSON的**站点相对路径**（以`/`开头）。这是唯一的跨级引用入口，也是惰性加载的边界。极少数手动条目不带`nextUrl`而是内联`children`数组——按下文节点判定顺序处理即可自然兼容 |
| `tag` | 自动条目 | string | 版本号，保留上游tag原样（可能带前导`v`）。旧的手动条目可能没有 |
| `default` | 仅最新版本条目 | boolean | "默认选中"标记。每次同步重排时，数据生产端会把它从其他条目上摘掉、只留在新的最新条目上；置顶条目一律不带 |
| `pinned` | 置顶条目 | boolean | 置顶声明，见下文 |
| `description` | 可选 | string | 选中该条目时显示的说明文本 |
| `descriptionUrl` | 可选 | string | 描述文本的URL（本站支持取回后展示；此线路数据未使用，但节点模型支持） |
| `disabled` | 可选 | boolean | 置灰禁选（此线路数据未使用） |
| 其他 | — | — | 未知字段原样透传。**忽略即可，不要报错** |

几个值得解释的语义：

- **为什么`name`是发布标题而`tag`才是版本号？** 上游Release的标题经常不是纯版本号（会带宣传语、日期或代号）。数据生产端把两者都保留下来：`name`给人看，`tag`给程序用。本站UI的展示规则是：`tag`存在且≠`name`时显示`name(tag)`，相同则只显示`name`。你照这个规则展示即可两全。
- **为什么`default`由数据生产端维护而不是前端"取第一条"？** 把"最新"的判定权放在数据生产侧，前端（和第三方）的选择逻辑就可以保持极简：找一个布尔标记。副作用是你要信任它——不要自己重排后另立"最新"。
- **为什么`nextUrl`是相对路径？** 树内引用与部署域解耦：站点换域名、或有人把整棵数据树fork到自己的静态托管下时，数据文件一个字节都不用改就能自洽运行（下文"托管副本"会用到这一点）。

#### 为什么`pinned`不参与版本排序

`pinned: true`的条目是**特殊用途条目**，不是版本序列的成员——典型用例是「最后一个有Boat后端的版本」这类历史保留条目：它有独立的价值（某些用户就是要找它），但把它塞进版本号序列既排不进去（名字里没有版本号）也不该排进去（它不代表"更新"）。

因此数据生产端的排序规则是"两桶制"：

- **置顶桶**：显式`pinned: true`的条目，原样保留、永远排在数组最前。它不参与"数据源最新版本"的判定，也不会被旧版本清理逻辑回收。
- **版本桶**：其余条目一律按版本号降序统一排序。版本号的解析顺序是：先从`nextUrl`路径反解（新旧两种目录形态都支持），失败再从`tag` → `version` → `name`依次提取（只接受"可选的前导`v` + 纯数字段"的形式，即`{主}.{次}.{修订}…`这类；允许剥掉前导`v`）。

还有一个**兜底规则**你要知道：既没有`pinned`又解析不出版本号的条目，会被当作置顶条目处理（这是为了保护历史遗留数据不被误排进版本序列）。所以你在index里可能遇到"看起来像普通条目却被排在最前"的项——它多半就是这种兜底置顶。

另外两点容易误解的地方：

- **`pinned`不被本站前端消费**。前端选择"默认项"看的是`default`；`pinned`只是数据生产端的排序与清理约定。第三方如果要做"最新版本"逻辑，参照`default` / 第一个非`pinned`条目即可。
- **不要对整个数组重新排序**。数组顺序本身就是"置顶在前 + 版本降序"，全局重排会把置顶条目混进版本序列，破坏数据生产端的语义。

### 版本文件（`nextUrl`指向的JSON）

版本文件是一个数组，每项是一个**下载叶子**——一个可下载文件：

```json
[
  { "arch": "all",         "url": "https://pan.huang1111.cn/f/{分享码}/{文件名}-all.apk",         "size": 123456789 },
  { "arch": "arm64-v8a",   "url": "https://pan.huang1111.cn/f/{分享码}/{文件名}-arm64-v8a.apk",   "size": 98765432 },
  { "arch": "armeabi-v7a", "url": "https://pan.huang1111.cn/f/{分享码}/{文件名}-armeabi-v7a.apk", "size": 87654321 },
  { "arch": "x86",         "url": "https://pan.huang1111.cn/f/{分享码}/{文件名}-x86.apk",         "size": 76543210 },
  { "arch": "x86_64",      "url": "https://pan.huang1111.cn/f/{分享码}/{文件名}-x86_64.apk",      "size": 65432109 }
]
```

（以上数值与链接均为占位。）

实际数据里的条目有几种来源形态（自动同步条目、手动补录条目），公共字段表如下：

| 本线写法 | 别名 | 必有 | 说明 |
|---|---|---|---|
| `url` | `downloadUrl` / `link` / `download_link` | 四者至少其一 | 网盘直链。归一化取值优先级：`downloadUrl` → `url` → `link` → `download_link`。**本线数据写`url`** |
| `arch` | `architecture` | 否 | 架构：`all` / `arm64-v8a` / `armeabi-v7a` / `x86` / `x86_64` 等。本线数据写`arch`。**不要假设五种架构齐全**：按文件名出条目的软件只有`name`没有`arch`（见下） |
| `name` | `file_name` | 否 | 条目名。旧手动条目是"all架构"这类展示名；按文件名出条目的自动条目是资产文件名 |
| `size` | `size_bytes` | 自动条目必有 | **字节数**（不是KB/MB）。自动条目的size是同步时与网盘实际文件核对过的精确值，可信；旧手动条目通常没有 |
| `description` | `unavailable_reason` | 否 | 描述文本；若条目不可用，这里通常是不可用原因 |
| `available` | — | 否 | 缺省视为`true`；只有显式`false`才表示"暂不可用"。本线数据未使用 |
| 其他 | — | — | 未知字段。忽略 |

#### 为什么有这么多别名字段

这是理解此线路数据的关键：此线路在`data/mirror.json`里没有`apiVer`，而本站的适配器注册表里只登记了少数几种"协议版本"；**所有未登记apiVer的线路共用同一个通用兼容适配器（plain）**。

这个适配器的字段表不是为此线路设计的，而是本站历史上所有自由格式来源的字段**并集**：

- `url` / `downloadUrl` / `link` / `download_link`——不同时期、不同来源的手写数据和旧脚本用了不同的字段名；
- `arch` / `architecture`、`name` / `file_name`、`size` / `size_bytes`、`description` / `unavailable_reason`——同理。

兼容层的取舍是：**别名集合只增不减**，归一化时按固定优先级取第一个非空者。这保证了老数据不用迁移，新来源可以继续用自己顺手的字段名。对你的启示：读数据时按同样的优先级取值（上面的伪代码已经这么写了），不要只盯某一个字段名；遇到没见过的字段忽略即可。

#### 为什么自动生成的版本文件只有少数几个字段

自动同步流程的写入原则是"**只写确凿掌握的信息**"：直链（同步时刚从网盘取到的）和精确字节数（写盘前与网盘实际文件逐个核对过）。其余扩展元数据——校验值、预发布标记、发布时间等——上游数据源（GitHub Release资产）并不总是提供，与其写空值或猜测值，不如不写。

这背后是本站展示层的约定：扩展元数据是"**上游提供了才显示**"的信息，渲染时整列为空的列会被自动删除。所以字段缺省不会在本站造成空列，也不会在你那边造成歧义——缺省就是"没有"，不是"是"或"否"。

#### 为什么叶子条目里没有版本号

版本号在**目录条目**上（`tag` / `name`），不在叶子文件里。一个版本文件就是这个版本的完整资产清单，由index条目定位；文件内部再重复一遍版本号是冗余。所以本站统一叶子模型里的`version`字段，在此线路上取的是叶子自身的`version`字段——本线不写，因此为空。**接入方应当自己把目录条目的`tag`/`name`作为版本号传递下去**，不要指望叶子里有。

#### 对齐本站的统一叶子模型（可选）

如果你想和本站前端共用一套渲染逻辑，可以把叶子归一化成这个形状（本站`normalizeDownloadItem`的输出）：

| 字段 | 来源 | 此线路典型值 |
|---|---|---|
| `name` | `name` → `file_name` | 架构展示名或文件名 |
| `version` | 叶子自身`version`字段 | 空字符串（版本号在目录条目上，自己传） |
| `architecture` | `architecture` → `arch` | `arch`的值 |
| `size` | `size` → `size_bytes` | 精确字节数，或null |
| `description` | `description` → `unavailable_reason` | 通常为空 |
| `downloadUrl` | `downloadUrl` → `url` → `link` → `download_link` | 网盘直链 |
| `available` | `available !== false` | `true` |
| `source` | 线路显示名 | `站长提供 (huang1111)` |
| `sha256` / `prerelease` / `contentType` / `assetId` / `tagName` / `launcher` / `publishedAt` | 扩展元数据 | 全部为空（本线来源不提供） |

## 数据处理规则

### 节点判定顺序与递归

兼容适配器对每个节点按以下顺序判定：

1. 顶层payload可以是**数组**，也可以是`{ "items": [...] }`或`{ "children": [...] }`的包装对象。
2. 对每个条目：
   - **有`children`** → 分组节点，对`children`递归做同样的判定；
   - **有`url` / `downloadUrl` / `link` / `download_link`之一** → 下载叶子，归一化（见字段表）；
   - **都没有** → 原样透传。
3. `children`的判定**优先于**URL字段：一个节点同时带`children`和`url`时按分组处理。这是刻意的——分组和叶子互斥，先判分组可以避免把目录误判成文件。

还有一个本站UI层的行为值得照抄：判断"到底了吗"看的是**数组里还有没有`children` / `items` / `nextUrl`**。只要还有，就继续渲染下一级选择；没有了，才渲染最终文件表格。推论是：**同一层数组要么全是目录条目，要么全是文件条目，不要混排**——混排会让"是否到底"的判定失真。

### 忽略未知字段

- 分组节点层：未知字段**原样透传**（本站保证它们能穿过适配器到达展示层）。
- 下载叶子层：归一化是**白名单式**的，未知字段会被丢弃。

对第三方的建议是双向的：消费时白名单式取值、忽略未知字段（本站未来会加字段，这是前向兼容的唯一方式）；自己生成数据时同理，别指望下游保留你没约定的字段。

### `available`语义

- 缺省 = `true`。只有显式`"available": false`才表示暂不可用。这是"例外标注"设计：绝大多数条目可用，不必每条都写`true`。
- `false`的展示语义是"**知情而非消失**"：本站UI仍然展示该行（含原因和URL），但禁止点击跳转。不可用原因通常在`description`（别名`unavailable_reason`）里。你如果也这样做，用户体验会与本站一致。

### 版本排序：数组已序，比较要用数字段

- index.json的顺序就是最终顺序：**置顶在前，版本降序**。一般接入方不需要自己排序。
- 如果你确实要排序（比如把多条线路的数据合并归档），注意本站的比较算法是**提取连续数字段逐段比较**（版本号被拆成各数字段，逐段比大小，缺的段补0），而**不是**SemVer库，更**不是**字符串比较——字典序会判定字符`1`小于字符`9`，于是按"新→旧"降序排列时，主版本号为两位数的条目反而被排到主版本号为一位数的条目之后（被当成更旧的版本），经典翻车点。
- 为什么不用严格SemVer：此线路的数据来自多个软件的Release tag，版本形态五花八门（多段式、日期式都有）。"抽数字段"是兼容面最大、行为最可预测的公约数。

### 目录形态：新旧并存，别解析路径

数据树里存在两种版本文件路径：

| 形态 | 路径模板 | 状态 |
|---|---|---|
| 新格式 | `/data/down/{软件id}/auto/{年}/{月}/{日}/{版本名}.json` | 自动同步在写的形态 |
| 旧格式 | `/data/down/{软件id}/{段}/{段}/…/{段}.json`（版本号按`.`拆段） | 历史保留，**已停止写入**，但与旧条目共存、解析兼容 |

为什么按日期分目录、日期下还要再建一层版本名目录：年月日取自上游Release的发布时间，**同一天可能发布多个版本**，再建一层版本名目录才能避免互相覆盖；网盘侧的目录层级与站内路径一一对应，方便同步流程做幂等校验。`auto`是保留命名空间——版本名以`v`/`V`/数字开头，旧格式的首段不可能撞上它，所以两种形态可以无歧义共存。

你不需要理解这些路径的含义，更不要解析它们：**路径是给同步流程和"跟随nextUrl"用的，不是给你用的**。同理也不要从直链URL里解析版本或架构信息——直链形如`https://pan.huang1111.cn/f/{分享码}/{文件名}.apk`，末段恰好是文件名，但这个形态没有任何协议保证。

## 常见疑问（FAQ）

**Q：为什么我拿到的版本文件只有`arch`/`url`/`size`几个字段？**
数据生产端只写确凿掌握的信息（直链 + 核对过的精确字节数）。其余字段属于"上游提供了才显示"的扩展元数据，缺省就是"没有"。这不是数据坏了，也不代表未来一直如此——字段可能随数据源能力增加，所以你的解析要白名单式、容忍缺省。

**Q：为什么有`url`/`downloadUrl`/`link`/`download_link`这么多没见过的字段？**
因此线路走的是本站所有未登记协议线路共用的兼容适配器，别名是历史各来源格式的并集，且只增不减。按优先级`downloadUrl` → `url` → `link` → `download_link`取第一个非空者即可。

**Q：为什么叶子条目里没有版本号？**
版本号在目录条目的`tag`/`name`上。自己从index条目传下去。

**Q：为什么`pinned`不参与版本排序、前端也不读它？**
置顶条目不是版本序列成员。它是数据生产端的排序/清理/最新判定约定；前端与第三方的"默认选中"都看`default`。

**Q：为什么有的版本目录路径是`auto/{年}/{月}/{日}/…`，有的是`{段}/{段}/…`？**
新格式与历史保留的旧格式。跟随`nextUrl`即可，无需关心。

**Q：为什么本站前端自己不缓存目录数据？**
用户切换线路时必须立刻看到最新目录，所以本站每次选择都重新请求。这与你在自己服务里做缓存完全不冲突——你是长期消费者，应该做缓存，本站不做只是产品语义不同。

## 实践建议

### 缓存与再验证

- 变更频率：`index.json`是"活文件"——新版本追加、旧版本清理时都会**整体重写**；版本文件写完后内容基本不变，但**可能被旧版本清理逻辑整文件删除**（部分软件配置了保留条数）。直链本身也可能随网盘侧策略变化或失效。
- 因此：对`index.json`用短缓存 + 条件请求再验证（静态托管一般会返回`ETag`/`Last-Modified`，可用`If-None-Match`/`If-Modified-Since`，以你实际收到的响应头为准）；对版本文件可以缓存得久一些，但收到404时必须回退到"重拉index → 重新解析"的路径，而不是把旧缓存当作永真。
- 不要把直链持久化为你自己的"稳定资源地址"。

### 版本排序与默认版本

- 默认版本 = 第一个`default: true`条目；找不到则取第一个非`pinned`条目。
- 需要自行排序时用数字段比较，千万别用字符串比较。
- 展示名称照本站规则：`tag`存在且≠`name`时显示`name(tag)`，否则显示`name`。

### 路径别写死

- 只跟随index条目里的`nextUrl`，永远不要自己拼版本文件路径（新旧两种目录形态、`auto`保留命名空间、文件名里的字符归一规则，都不是你应该依赖的细节）。
- `nextUrl`以`/`开头，是**站点相对路径**，拼上站点origin才能请求。别把它原样当完整URL用。
- 同样，**不要把`nextUrl`当下载直链给用户**——它是下一级JSON的地址，不是文件。

### 链接安全

- 渲染下载链接前校验协议：只接受`http:` / `https:`。本站前端在渲染前做完全相同的校验，非法URL不产生可点击元素——这不是多余防御，数据里混入意外协议的成本为零、后果真实。
- 直链在第三方网盘域（`pan.huang1111.cn`）上。不要在自家服务端转存、代理或重签直链；也不要解析直链URL的结构来推断元信息。
- 把链接**原样**交给用户，别加跳转包装——既拖慢下载，也让用户失去对目标域的判断依据。

### 架构与容错

- `arch`可能缺省（按文件名出条目的软件没有该字段）。展示时缺省回退到"从文件名推断"或"通用"。本站的做法是：显式`architecture`优先，否则用一组架构正则去匹配文件名/URL。
- 单条直链失效不致命：展示明确的错误/失效状态，并引导用户回到本站下载页获取最新直链。
- 顶层不是数组、条目缺`name`、`nextUrl` 404——都按"数据形态可能演进"处理：跳过坏条目，不要让整个目录渲染失败。

## 复用与集成方式

按投入从低到高，三种方式（前两种即"fork本站数据"的两种形态）：

### 方式一：远程引用 + 重写`nextUrl`（推荐）

不复制任何数据文件。运行时拉本站的index.json，把每个条目中以`/`开头的`nextUrl`重写为`{站点origin} + nextUrl`的绝对URL，其余原样透传给你的渲染层。

```text
你的服务 ──拉取──► https://foldcraftlauncher.cn/data/down/{软件id}/index.json
   │                     nextUrl: /data/down/{软件id}/auto/{年}/{月}/{日}/{版本名}.json
   └──重写为绝对 URL，继续按 nextUrl 跟随子级；叶子里的直链本来就跨域，无需处理
```

为什么可行：整棵树的站内跨级引用**只有`nextUrl`一处**，且都是相对路径；版本文件内部不含任何回指本站的路径，只剩跨域直链。这是"目录结构对前端透明"设计的直接结果——重写一层目录条目，整棵树就归你调度。

代价与注意：你依赖本站的可用性；数据变更规则以"缓存与再验证"为准；`pinned`/`default`的语义照前文处理，不要自己重新发明"最新版本"。

### 方式二：托管副本（fork数据树）

把`data/down/{软件id}/`整棵目录复制到你自己的静态托管下。因为树内引用全是相对路径，**整树搬迁即自洽**，你自己的入口就是`https://你的域/data/down/{软件id}/index.json`，一个字节的JSON都不用改。

代价：副本不会自动跟进上游更新——新版本、直链变化、旧版本清理都不会发生，你需要自建同步流程或定期手动搬运数据。适合需要完全自主可控、或要在内网等受限环境分发的场景。

### 方式三：纯外链

不做任何数据集成：在自己页面放一个指向本站下载页或`https://foldcraftlauncher.cn/data/down/{软件id}/index.json`的入口链接；或者只在拿到直链后原样展示。维护成本最低，数据新鲜度与本站一致，但用户要跳离你的站点。适合"我只是想给用户一个入口"的场景。

| 方式 | 数据新鲜度 | 维护成本 | 自主性 |
|---|---|---|---|
| 远程引用 + 重写 | 跟随本站 | 低 | 中（依赖本站可用性） |
| 托管副本 | 需自行同步 | 高 | 完全 |
| 纯外链 | 跟随本站 | 最低 | 低 |

## 附录 A：手动条目模板

本站仓库内`data/down/模板.json`是手动补录数据的最小骨架——五种常用架构各占一条，`url`留空待填：

```json
[
  { "arch": "all",         "url": "" },
  { "arch": "arm64-v8a",   "url": "" },
  { "arch": "armeabi-v7a", "url": "" },
  { "arch": "x86",         "url": "" },
  { "arch": "x86_64",      "url": "" }
]
```

它印证了下载叶子的最小消费单元：**一条数据 = "哪个架构 + 哪个直链"**，其余字段全部可选。你若要自建同形态的数据（方式二），照这个骨架即可被任何按本文档实现的消费端读取。

## 附录 B：叶子字段取值优先级速查

```text
downloadUrl = downloadUrl || url || link || download_link || ""
name        = name        || file_name       || ""
architecture= architecture || arch            || ""
size        = size        ?? size_bytes      ?? null    （字节数）
description = description || unavailable_reason || ""
available   = available !== false                       （缺省 true）
version     = 叶子自身 version 字段（本线不写；从目录条目的 tag/name 传）
source      = 线路显示名："站长提供 (huang1111)"
```

## 附录 C：URL模板速查

| 用途 | 模板 |
|---|---|
| 软件清单 | `https://foldcraftlauncher.cn/data/software.json` |
| 软件详情（线路引用） | `https://foldcraftlauncher.cn/data/software/{软件id}/detail.json` |
| 本线路入口（版本目录） | `https://foldcraftlauncher.cn/data/down/{软件id}/index.json` |
| 版本文件（新格式） | `https://foldcraftlauncher.cn/data/down/{软件id}/auto/{年}/{月}/{日}/{版本名}.json` |
| 版本文件（旧格式，历史保留） | `https://foldcraftlauncher.cn/data/down/{软件id}/{段}/{段}/…/{段}.json` |
| 网盘直链（叶子内提供） | `https://pan.huang1111.cn/f/{分享码}/{文件名}` |

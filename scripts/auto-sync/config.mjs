// config.mjs — 线路1 自动同步：环境变量与全局常量
// 仅从环境变量读凭据（GHA secret 注入 / 本地手动 export），仓库内不落任何凭据。

import { normalizeSession } from './session.mjs';

export const ENV = {
  // 网盘 API（默认线上源，测试可覆盖）
  HOST: (process.env.H1111_HOST || 'https://pan.huang1111.cn').replace(/\/+$/, ''),
  // ---- 凭据（两种，优先用会话）----
  // ⚠ 2026-10-07 起站点把**登录**改成交互式验证（图形点选/输入/拖滑块，人眼专用），
  //    密码登录无法自动化 → H1111_USER/PASSWORD 这条路**必然失败**，仅作站点改回时的回退。
  //    现在走 H1111_SESSION：人工登录一次拿到的 cloudreve-session cookie 值（实测 60 天有效）。
  //    如何取值与更新，见 scripts/auto-sync/README.md「会话 cookie」一节。
  //
  // ⚠ 这里做 normalizeSession 清洗：从 DevTools 复制时极易带上 `cloudreve-session=` 前缀、
  //    引号、尾随换行或前后空格，直接当 cookie 用会 401，而报错只说「会话已失效」——
  //    用户根本想不到是多粘了字符。实测见 tools/refresh-session.mjs 与 _probe-paste-variants。
  SESSION: normalizeSession(process.env.H1111_SESSION),
  USER: process.env.H1111_USER || '',
  PASSWORD: process.env.H1111_PASSWORD || '',
  // GitHub 相关：
  //   · GHA 里由平台自动注入 GITHUB_TOKEN（无需配置）
  //   · 本地跑时手动 export GITHUB_TOKEN 可把 API 限额从 60 次/时 提到 5000 次/时；
  //     只读公开数据用**无需任何权限**的 token 即可（classic 不勾 scope / fine-grained 只读 public）
  //   · 兼容 gh CLI 惯用的 GH_TOKEN（两个都设时 GITHUB_TOKEN 优先）
  GITHUB_TOKEN: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY || '',
  GITHUB_REF_NAME: process.env.GITHUB_REF_NAME || '',
  // 注：不再有 IS_GHA —— 旧 ctx 用它决定是否发 ::group::，日志重构后已无用。
  //     需要判断是否在 Actions 里时，直接看 process.env.GITHUB_ACTIONS（logger.mjs 就是这么做的）。
  // 单个版本的离线下载轮询上限（毫秒），可按需覆盖
  DOWNLOAD_TIMEOUT_MS: Number(process.env.AUTO_SYNC_DOWNLOAD_TIMEOUT_MS || 2 * 60 * 1000),
};

// 重试策略
// 说明（2026-10-07 更新：登录已改交互式验证，见 ENV.SESSION 处的说明）：
//   · **登录**不再走本文件的重试链路 —— 密码登录被交互式验证挡住，直接改用会话 cookie。
//   · **取直链**仍走下面这条链路（实测 direct_link 的 required.interactive = 0，只要 PoW）。
//
// 说明（2026-10-02 起，站点已改为 captcha policy v2，旧的「图形验证码/裸 PoW」两条路全部作废）：
//   验证流程变为一次「挑战 → 许可」链路：正常请求 → 41700 拿 policy → 解 PoW
//   → POST /site/captcha/policy 换许可 → 带 X-Cloudreve-Captcha-Permit 重发原请求。
//   因此不再有「换新验证码 10 次」「回退 PoW 3 次」的分阶段重试，改为**整条链路按次重试**。
//   详情见 h1api.mjs 文件头与 docs/huang1111-api-notes.md §0.3 / §0.7。
const envPositiveInt = (name, fallback, max = 0) => {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  const value = Math.floor(raw);
  return max > 0 ? Math.min(max, value) : value;
};
const envNonNegativeInt = (name, fallback) => {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw < 0) return fallback;
  return Math.floor(raw);
};

export const RETRY = {
  VERIFY_ATTEMPTS: 3,     // 完整验证链路（41700 → PoW → policy → permit 重发）：最多 3 次，
                          // 每次换新 policy/挑战（41701 许可被拒、挑战过期等都在此重走）
  POW_SOLVE_TIMEOUT_MS: Number(process.env.AUTO_SYNC_POW_TIMEOUT_MS || 150 * 1000),
                          // 单次 PoW 求解硬超时。求解为单线程逐 counter 试算（counterLimit 上限 5000），
                          // 耗时随答案位置浮动，需留足余量；同时受挑战自身 expiresAt（约 1200s）约束，两者取小。
  DOWNLOAD_ATTEMPTS: 3,   // 离线下载失败：整段「提交+轮询」最多 3 次
  GENERIC_ATTEMPTS: 2,    // 其他任何失败（网络/接口异常）：最多 2 次
  // GitHub Releases 拉取：最多尝试次数（含首次）。本地托盘在「配置 → sync阶段」可单独改，
  // 通过环境变量 AUTO_SYNC_GITHUB_ATTEMPTS 传入；GHA 不设置时用默认 2。
  GITHUB_ATTEMPTS: envPositiveInt('AUTO_SYNC_GITHUB_ATTEMPTS', 2, 20),
  GITHUB_RETRY_DELAY_MS: envNonNegativeInt('AUTO_SYNC_GITHUB_RETRY_DELAY_MS', 2000),
  GITHUB_FETCH_TIMEOUT_MS: envPositiveInt('AUTO_SYNC_GITHUB_FETCH_TIMEOUT_MS', 20 * 1000),
};

export const TIMING = {
  POLL_INTERVAL_MS: 5000,          // 离线下载轮询间隔
  POW_PROGRESS_INTERVAL_MS: 5000,  // PoW 求解进度日志间隔（单线程首次求解可能要几十秒，避免以为卡死）
  COOLDOWN_DEFAULT_MS: 5000,       // 41702 限流未给 retry_after 时的默认退避
};

// 批量提交上限（huang1111 对离线下载任务数有限制，需分批提交）
export const LIMIT = {
  OFFLINE_BATCH: 5, // 离线下载每批提交的 URL 数
};

import { t, getCurrentLang, getLanguageOrder } from '../common/i18n.js';
import { readPreference } from './preferences.js';

/**
 * 排障页的纯环境采集与本地功能检测。
 * 不发起外部网络请求；网络探测与页面渲染由 controller / view 负责。
 */

/**
 * 读取 UAParser 解析结果。
 * @returns {{ua: string, result: object|null, error: string|null}}
 */
export function collectUAParser() {
  const ua = navigator.userAgent || '';
  if (typeof window.UAParser !== 'function') {
    return { ua, result: null, error: t('troubleshoot.env.uaParserMissing') };
  }
  try {
    const result = new window.UAParser().getResult();
    return { ua, result, error: null };
  } catch (error) {
    return { ua, result: null, error: error?.message || String(error) };
  }
}

/**
 * 将 UAParser 结果拆为浏览器/引擎/系统/设备/CPU 的可读文本。
 * @param {object|null} result UAParser 的 getResult() 返回值
 * @returns {Array<{key: string, label: string, value: string}>}
 */
export function formatUAParserRows(result) {
  if (!result || typeof result !== 'object') return [];
  const join = (name, version) => {
    if (!name) return t('troubleshoot.env.na');
    return version ? `${name} ${version}` : name;
  };
  return [
    { key: 'browser', label: t('troubleshoot.env.browser'), value: join(result.browser?.name, result.browser?.version) },
    { key: 'engine', label: t('troubleshoot.env.engine'), value: join(result.engine?.name, result.engine?.version) },
    { key: 'os', label: t('troubleshoot.env.os'), value: join(result.os?.name, result.os?.version) },
    {
      key: 'device',
      label: t('troubleshoot.env.device'),
      value: [result.device?.vendor, result.device?.model, result.device?.type].filter(Boolean).join(' ') || t('troubleshoot.env.na'),
    },
    { key: 'cpu', label: t('troubleshoot.env.cpu'), value: join(result.cpu?.architecture, result.cpu?.bitness) },
  ];
}

/**
 * 采集浏览器与设备环境信息。
 * @returns {{uaInfo: object, rows: Array<{key: string, label: string, value: string}>, viewport: string, colorScheme: string, reducedMotion: string}}
 */
export function collectEnvironment() {
  const uaInfo = collectUAParser();
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const nav = navigator;
  const uaData = nav.userAgentData;
  const clientHints = uaData
    ? JSON.stringify({
      brands: uaData.brands,
      mobile: uaData.mobile,
      platform: uaData.platform,
    }, null, 2)
    : t('troubleshoot.env.na');

  const rows = [
    { key: 'platform', label: t('troubleshoot.env.platform'), value: nav.platform || t('troubleshoot.env.na') },
    { key: 'vendor', label: t('troubleshoot.env.vendor'), value: nav.vendor || t('troubleshoot.env.na') },
    {
      key: 'languages',
      label: t('troubleshoot.env.languages'),
      value: Array.isArray(nav.languages) && nav.languages.length ? nav.languages.join(', ') : (nav.language || t('troubleshoot.env.na')),
    },
    { key: 'hardwareConcurrency', label: t('troubleshoot.env.hardwareConcurrency'), value: String(nav.hardwareConcurrency ?? t('troubleshoot.env.na')) },
    { key: 'deviceMemory', label: t('troubleshoot.env.deviceMemory'), value: String(nav.deviceMemory ?? t('troubleshoot.env.na')) },
    { key: 'timezone', label: t('troubleshoot.env.timezone'), value: Intl.DateTimeFormat?.().resolvedOptions?.().timeZone || t('troubleshoot.env.na') },
    { key: 'online', label: t('troubleshoot.env.online'), value: nav.onLine ? t('troubleshoot.env.onlineYes') : t('troubleshoot.env.onlineNo') },
    { key: 'touch', label: t('troubleshoot.env.touch'), value: ('ontouchstart' in window || nav.maxTouchPoints > 0) ? t('troubleshoot.env.supported') : t('troubleshoot.env.unsupported') },
    { key: 'cookies', label: t('troubleshoot.env.cookies'), value: nav.cookieEnabled ? t('troubleshoot.env.yes') : t('troubleshoot.env.no') },
    { key: 'dnt', label: t('troubleshoot.env.dnt'), value: String(nav.doNotTrack ?? t('troubleshoot.env.na')) },
    { key: 'colorScheme', label: t('troubleshoot.env.colorScheme'), value: prefersDark ? 'dark' : 'light' },
    { key: 'reducedMotion', label: t('troubleshoot.env.reducedMotion'), value: prefersReducedMotion ? 'reduce' : 'no-preference' },
    { key: 'clientHints', label: t('troubleshoot.env.clientHints'), value: clientHints },
  ];

  const viewport = t('troubleshoot.env.viewport', {
    width: window.innerWidth,
    height: window.innerHeight,
    sw: window.screen?.width ?? '?',
    sh: window.screen?.height ?? '?',
    dpr: window.devicePixelRatio ?? '?',
  });

  return { uaInfo, rows, viewport };
}

/**
 * 检测本地存储与站点偏好。
 * @returns {{checks: Array<object>, preferences: Array<{key: string, value: string}>, themeValue: string, languageValue: string, storageInfo: object}}
 */
export function collectStorageChecks() {
  const checks = [];
  const probe = (storage, labelKey) => {
    const key = 'fdn-troubleshoot-probe';
    try {
      storage.setItem(key, 'ok');
      const value = storage.getItem(key);
      storage.removeItem(key);
      checks.push({
        label: t(labelKey),
        status: value === 'ok' ? 'pass' : 'fail',
        detail: value === 'ok' ? t('troubleshoot.storage.ok') : t('troubleshoot.storage.failed'),
      });
    } catch (error) {
      checks.push({
        label: t(labelKey),
        status: 'fail',
        detail: `${t('troubleshoot.storage.failed')}：${error?.message || error}`,
      });
    }
  };

  probe(window.localStorage, 'troubleshoot.storage.localStorage');
  probe(window.sessionStorage, 'troubleshoot.storage.sessionStorage');

  // Cookie 探测：写入后检查是否可读，再过期删除。
  let cookieOk = false;
  let cookieDetail = '';
  try {
    document.cookie = 'fdn_troubleshoot_probe=ok; path=/; max-age=60; SameSite=Lax';
    cookieOk = document.cookie.split(';').some((item) => item.trim().startsWith('fdn_troubleshoot_probe='));
    document.cookie = 'fdn_troubleshoot_probe=; path=/; max-age=0; SameSite=Lax';
    cookieDetail = cookieOk ? t('troubleshoot.storage.ok') : t('troubleshoot.storage.cookieFailed');
  } catch (error) {
    cookieDetail = `${t('troubleshoot.storage.failed')}：${error?.message || error}`;
  }
  checks.push({
    label: t('troubleshoot.storage.cookie'),
    status: cookieOk ? 'pass' : 'warn',
    detail: cookieDetail,
  });

  // 列出站点偏好；单项读取失败不影响其他项。
  const preferences = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith('fdn-')) continue;
      if (key.startsWith('fdn-announcement-')) {
        preferences.push({ key, value: '[read hash]' });
        continue;
      }
      const value = window.localStorage.getItem(key) ?? '';
      preferences.push({ key, value: value.length > 240 ? `${value.slice(0, 240)}…` : value });
    }
  } catch (_) {
    // 上面的 localStorage 探测已记录不可用，这里静默降级为空列表。
  }
  preferences.sort((a, b) => a.key.localeCompare(b.key));

  // 收藏数据
  let bookmarksCount = 0;
  let bookmarksOk = true;
  try {
    const raw = window.localStorage.getItem('fdn-bookmarks');
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      bookmarksCount = parsed.length;
    } else {
      bookmarksOk = false;
    }
  } catch (_) {
    bookmarksOk = false;
  }
  checks.push({
    label: t('troubleshoot.storage.bookmarks'),
    status: bookmarksOk ? 'pass' : 'warn',
    detail: bookmarksOk
      ? t('troubleshoot.storage.bookmarksCount', { count: bookmarksCount })
      : t('troubleshoot.storage.bookmarksInvalid'),
  });

  const themeValue = t('troubleshoot.storage.themeValue', {
    layout: readPreference('fdn-theme', 'auto'),
    primary: readPreference('fdn-theme-primary', 'teal'),
    accent: readPreference('fdn-theme-accent', 'green'),
    resolved: document.documentElement.dataset.xfTheme || '?',
  });

  const languageValue = t('troubleshoot.storage.languageValue', {
    lang: getCurrentLang(),
    order: getLanguageOrder().join(', '),
  });

  const i18nSample = t('troubleshoot.section.summary');
  const i18nOk = Boolean(i18nSample) && i18nSample !== 'troubleshoot.section.summary';
  checks.push({
    label: t('troubleshoot.storage.i18n'),
    status: i18nOk ? 'pass' : 'warn',
    detail: i18nOk ? t('troubleshoot.storage.i18nOk', { lang: getCurrentLang() }) : t('troubleshoot.storage.i18nFail'),
  });

  return {
    checks,
    preferences,
    themeValue,
    languageValue,
    storageInfo: { bookmarksCount, bookmarksOk },
  };
}

/**
 * 检测浏览器基础功能（同步部分）。
 * @returns {Array<object>} 检查项数组
 */
export function collectFeatureChecks() {
  const checks = [];
  const add = (labelKey, ok, detail = '') => {
    checks.push({
      label: t(labelKey),
      status: ok ? 'pass' : 'warn',
      detail: detail || t(ok ? 'troubleshoot.features.supported' : 'troubleshoot.features.unsupported'),
    });
  };

  add('troubleshoot.features.fetch', typeof fetch === 'function');
  add('troubleshoot.features.abort', typeof AbortController === 'function');
  add('troubleshoot.features.wasm', typeof WebAssembly === 'object');
  add('troubleshoot.features.intl', typeof Intl === 'object' && typeof Intl.DateTimeFormat === 'function');
  add('troubleshoot.features.url', typeof URL === 'function' && typeof URLSearchParams === 'function');

  let canvasOk = false;
  try {
    const canvas = document.createElement('canvas');
    canvasOk = Boolean(canvas.getContext?.('2d'));
  } catch (_) {
    canvasOk = false;
  }
  add('troubleshoot.features.canvas', canvasOk);

  let webglDetail = t('troubleshoot.features.unsupported');
  let webglOk = false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      webglOk = true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      webglDetail = renderer ? t('troubleshoot.features.webglRenderer', { renderer }) : t('troubleshoot.features.supported');
    }
  } catch (_) {
    webglOk = false;
  }
  checks.push({
    label: t('troubleshoot.features.webgl'),
    status: webglOk ? 'pass' : 'warn',
    detail: webglDetail,
  });

  const clipboardOk = Boolean(navigator.clipboard) && window.isSecureContext;
  checks.push({
    label: t('troubleshoot.features.clipboard'),
    status: clipboardOk ? 'pass' : 'warn',
    detail: clipboardOk
      ? t('troubleshoot.features.supported')
      : t('troubleshoot.features.clipboardInsecure'),
  });

  add('troubleshoot.features.share', typeof navigator.share === 'function');
  add('troubleshoot.features.fullscreen', typeof document.documentElement.requestFullscreen === 'function');
  add('troubleshoot.features.serviceWorker', 'serviceWorker' in navigator, 'serviceWorker' in navigator
    ? t('troubleshoot.features.serviceWorkerNone')
    : t('troubleshoot.features.unsupported'));

  if ('Notification' in window) {
    checks.push({
      label: t('troubleshoot.features.notification'),
      status: 'info',
      detail: t('troubleshoot.features.notificationPerm', { perm: Notification.permission }),
    });
  } else {
    checks.push({
      label: t('troubleshoot.features.notification'),
      status: 'warn',
      detail: t('troubleshoot.features.unsupported'),
    });
  }

  return checks;
}

/**
 * 检测站点依赖与页面元素。
 * @returns {{checks: Array<object>, stylesheetCount: number}}
 */
export function collectDependencyChecks() {
  const checks = [];
  const push = (key, labelKey, ok, missingDetail, okDetail) => {
    checks.push({
      label: t(labelKey),
      status: ok ? 'pass' : 'warn',
      detail: ok ? okDetail : missingDetail,
    });
  };

  push(
    'mdui',
    'troubleshoot.deps.windowMdui',
    Boolean(window.mdui),
    t('troubleshoot.deps.notLoadedWarn'),
    t('troubleshoot.deps.loaded'),
  );
  push(
    'ua',
    'troubleshoot.deps.windowUa',
    typeof window.UAParser === 'function',
    t('troubleshoot.deps.notLoaded'),
    t('troubleshoot.deps.loaded'),
  );
  push(
    'la',
    'troubleshoot.deps.windowAnalytics',
    typeof window.LA === 'object' && window.LA !== null,
    t('troubleshoot.deps.analyticsBlocked'),
    t('troubleshoot.deps.loaded'),
  );
  push(
    'marked',
    'troubleshoot.deps.lazyMarked',
    typeof window.marked === 'object' && window.marked !== null,
    t('troubleshoot.deps.notLoadedWarn'),
    t('troubleshoot.deps.loaded'),
  );
  push(
    'dompurify',
    'troubleshoot.deps.lazyPurify',
    Boolean(window.DOMPurify),
    t('troubleshoot.deps.notLoadedWarn'),
    t('troubleshoot.deps.loaded'),
  );

  const stylesheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
  const missing = stylesheets.filter((link) => !link.sheet).map((link) => link.href);
  checks.push({
    label: t('troubleshoot.deps.stylesheets'),
    status: missing.length === 0 ? 'pass' : 'fail',
    detail: missing.length === 0
      ? t('troubleshoot.deps.stylesheetOk', { count: stylesheets.length })
      : t('troubleshoot.deps.stylesheetMissing', { href: missing.join(', ') }),
  });

  const selectors = ['#menu_btn', '#troubleshoot-content'];
  const missingDom = selectors.filter((selector) => !document.querySelector(selector));
  checks.push({
    label: t('troubleshoot.deps.dom'),
    status: missingDom.length === 0 ? 'pass' : 'fail',
    detail: missingDom.length === 0 ? t('troubleshoot.deps.domOk') : t('troubleshoot.deps.domMissing', { list: missingDom.join(', ') }),
  });

  return { checks, stylesheetCount: stylesheets.length };
}

/**
 * 异步检测浏览器功能：存储配额估算。
 * @returns {Promise<Array<object>>}
 */
export async function collectAsyncFeatureChecks() {
  const checks = [];
  if (navigator.storage?.estimate) {
    try {
      const { usage, quota } = await navigator.storage.estimate();
      checks.push({
        label: t('troubleshoot.features.storageEstimate'),
        status: 'pass',
        detail: t('troubleshoot.features.storageEstimateValue', {
          usage: formatBytes(usage),
          quota: formatBytes(quota),
        }),
      });
    } catch (error) {
      checks.push({
        label: t('troubleshoot.features.storageEstimate'),
        status: 'warn',
        detail: `${t('troubleshoot.features.storageEstimateFail')}：${error?.message || error}`,
      });
    }
  } else {
    checks.push({
      label: t('troubleshoot.features.storageEstimate'),
      status: 'warn',
      detail: t('troubleshoot.features.unsupported'),
    });
  }
  return checks;
}

/**
 * 字节数格式化（诊断报告内使用，独立于行为设置避免依赖视图层）。
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '?';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = Math.min(Math.max(Math.floor(Math.log(bytes) / Math.log(1024)), 0), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(2)} ${units[i]}`;
}

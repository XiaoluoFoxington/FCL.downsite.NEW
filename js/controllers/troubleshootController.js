import {
  detectSystemInfo,
  buildSystemMessages,
  matchArchitecture,
  ARCHITECTURE_RULES,
} from '../domain/systemInfo.js';
import { getJSON, getText } from '../http/client.js';
import { createSafeContent, escapeHtml } from '../security/content.js';
import { logError } from '../common/logger.js';
import { t, getCurrentLang, getLanguageOrder } from '../common/i18n.js';
import { showSnackbar } from '../views/uiComponents.js';
import { showToast } from '../common/toast.js';
import { renderTableStatus } from '../views/commonView.js';
import {
  renderKeyValueRows,
  renderFeatureRows,
  renderEndpointRows,
  renderArchRulesRows,
  renderStorageRows,
  renderArchMessages,
  renderText,
  setupStickyTable,
} from '../views/troubleshootView.js';

/** 需要检测的本站数据源与模板。 */
const ENDPOINTS = [
  { key: 'software', url: '/data/software.json', type: 'json' },
  { key: 'tags', url: '/data/tag.json', type: 'json' },
  { key: 'mirrors', url: '/data/mirror.json', type: 'json' },
  { key: 'settings', url: '/data/setting.json', type: 'json' },
  { key: 'feedback', url: '/data/feedback.json', type: 'json' },
  { key: 'friends', url: '/data/friends.json', type: 'json' },
  { key: 'contribute', url: '/data/contribute.json', type: 'json' },
  { key: 'usedProjects', url: '/data/usedProj.json', type: 'json' },
  { key: 'versionInfo', url: '/data/verInfo.json', type: 'json' },
  { key: 'announcement', url: '/data/announcement.html', type: 'text' },
  { key: 'drawer', url: '/data/drawer.html', type: 'text' },
  { key: 'sponsorRemind', url: '/data/sponsorRemind.html', type: 'text' },
  { key: 'icon', url: '/data/software/114514/fdn_icon.avif', type: 'head' },
];

/** 把任意值安全序列化为 JSON 文本。 */
function safeStringify(value) {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch (error) {
    return String(value);
  }
}

/** 拼接名称与版本号。 */
function formatNamedVersion(part) {
  if (!part?.name) return '';
  return part.version ? `${part.name} ${part.version}` : part.name;
}

/** 当前浏览器是否允许访问指定 Web Storage，并测试一次读写后清理。 */
function testStorage(getStorage) {
  const key = '__fdn_troubleshoot_test__';
  const value = String(Date.now());
  try {
    const storage = getStorage();
    storage.setItem(key, value);
    const ok = storage.getItem(key) === value;
    storage.removeItem(key);
    return ok;
  } catch (error) {
    return false;
  }
}

/** 读取一个存储区域的全部键值。 */
function collectStorageArea(name, areaLabel) {
  try {
    const storage = window[name];
    return Object.keys(storage)
      .sort()
      .map((key) => ({ area: areaLabel, key, value: storage.getItem(key) ?? '' }));
  } catch (error) {
    return [{ area: areaLabel, key: t('common.error'), value: error.message }];
  }
}

/** 读取环境信息并转成表格行。 */
function collectEnvRows() {
  const booleanText = (value) => (value ? t('common.yes') : t('common.no'));
  const reducers = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches;
  const languages = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages.join(', ')
    : navigator.language;
  const order = getLanguageOrder();
  const themeStorage = (() => {
    try {
      return localStorage.getItem('fdn-theme') || 'auto';
    } catch {
      return t('common.unknown');
    }
  })();
  return [
    { label: t('troubleshoot.env.url'), value: window.location.href },
    { label: t('troubleshoot.env.referrer'), value: document.referrer || t('troubleshoot.none') },
    { label: t('troubleshoot.env.platform'), value: navigator.platform || t('common.unknown') },
    { label: t('troubleshoot.env.language'), value: languages || t('common.unknown') },
    { label: t('troubleshoot.env.languageOrder'), value: `${getCurrentLang()} (${order.join(', ')})` },
    { label: t('troubleshoot.env.timezone'), value: Intl.DateTimeFormat().resolvedOptions().timeZone || t('common.unknown') },
    { label: t('troubleshoot.env.screen'), value: `${window.screen.width} × ${window.screen.height}` },
    { label: t('troubleshoot.env.viewport'), value: `${window.innerWidth} × ${window.innerHeight}` },
    { label: t('troubleshoot.env.dpr'), value: String(window.devicePixelRatio ?? t('common.unknown')) },
    { label: t('troubleshoot.env.touchPoints'), value: String(navigator.maxTouchPoints ?? 0) },
    { label: t('troubleshoot.env.cpuCores'), value: String(navigator.hardwareConcurrency ?? t('common.unknown')) },
    { label: t('troubleshoot.env.deviceMemory'), value: navigator.deviceMemory != null ? String(navigator.deviceMemory) : t('common.unknown') },
    { label: t('troubleshoot.env.online'), value: booleanText(navigator.onLine) },
    { label: t('troubleshoot.env.cookie'), value: booleanText(navigator.cookieEnabled) },
    { label: t('troubleshoot.env.theme'), value: `${document.documentElement.dataset.xfTheme || t('common.unknown')} / ${themeStorage}` },
    { label: t('troubleshoot.env.direction'), value: document.documentElement.dir || 'ltr' },
    { label: t('troubleshoot.env.visibility'), value: document.visibilityState || t('common.unknown') },
    { label: t('troubleshoot.env.pointer'), value: coarsePointer ? 'coarse' : 'fine' },
    { label: t('troubleshoot.env.reducedMotion'), value: booleanText(Boolean(reducers)) },
  ];
}

/** 检测站点依赖与浏览器能力。 */
function collectFeatures() {
  const add = (key, status, detailKey, params) => ({
    key,
    name: t(`troubleshoot.feature.${key}`),
    status,
    detail: t(`troubleshoot.featureDetail.${detailKey}`, params),
  });
  const features = [];

  const mduiOk = typeof window.mdui === 'object' && window.mdui !== null
    && typeof window.mdui.Drawer === 'function'
    && typeof window.mdui.Panel === 'function';
  features.push(add('mdui', mduiOk ? 'pass' : 'fail', mduiOk ? 'mduiOk' : 'mduiFail'));

  const iconsOk = Boolean(document.fonts?.check?.('24px "Material Icons"'));
  features.push(add('materialIcons', iconsOk ? 'pass' : 'warn', iconsOk ? 'iconsOk' : 'iconsFail'));

  const uaParserOk = typeof window.UAParser === 'function';
  features.push(add('uaParser', uaParserOk ? 'pass' : 'fail', uaParserOk ? 'uaParserOk' : 'uaParserFail'));

  const httpOk = typeof window.fetch === 'function' && typeof window.AbortController === 'function';
  features.push(add('httpClient', httpOk ? 'pass' : 'fail', httpOk ? 'httpOk' : 'httpFail'));

  const localOk = testStorage(() => window.localStorage);
  features.push(add('localStorage', localOk ? 'pass' : 'fail', localOk ? 'localStorageOk' : 'localStorageFail'));

  const sessionOk = testStorage(() => window.sessionStorage);
  features.push(add('sessionStorage', sessionOk ? 'pass' : 'fail', sessionOk ? 'sessionStorageOk' : 'sessionStorageFail'));

  const clipboardOk = Boolean(navigator.clipboard?.writeText);
  features.push(add('clipboard', clipboardOk ? 'pass' : 'warn', clipboardOk ? 'clipboardOk' : 'clipboardWarn'));

  const i18nOk = t('troubleshoot.title') !== 'troubleshoot.title';
  features.push(add('i18n', i18nOk ? 'pass' : 'fail', i18nOk ? 'i18nOk' : 'i18nFail'));

  const themeOk = document.documentElement.dataset.xfTheme === 'light' || document.documentElement.dataset.xfTheme === 'dark';
  features.push(add('theme', themeOk ? 'pass' : 'fail', themeOk ? 'themeOk' : 'themeFail'));

  const drawerOk = Boolean(document.getElementById('menu_btn')) && typeof window.mdui?.Drawer === 'function';
  features.push(add('drawer', drawerOk ? 'pass' : 'fail', drawerOk ? 'drawerOk' : 'drawerFail'));

  const domApisOk = typeof window.ResizeObserver === 'function'
    && typeof window.IntersectionObserver === 'function'
    && typeof window.matchMedia === 'function';
  features.push(add('domApis', domApisOk ? 'pass' : 'warn', domApisOk ? 'domApisOk' : 'domApisWarn'));

  features.push(add('lazyContent', 'info', 'lazyIdle'));
  return features;
}

/** 等待字体状态稳定（超时也继续，不让检测卡住）。 */
async function waitForFonts() {
  if (!document.fonts?.ready) return;
  try {
    await Promise.race([
      document.fonts.ready,
      new Promise((resolve) => window.setTimeout(resolve, 1500)),
    ]);
  } catch {
    // 字体检测失败不影响其余项目。
  }
}

/** 把数据源响应格式化为可读摘要。 */
function describePayload(type, data) {
  if (type === 'json') {
    if (Array.isArray(data)) return t('troubleshoot.endpointCount', { count: data.length });
    if (data && typeof data === 'object') {
      if (typeof data.gitHash === 'string') return t('troubleshoot.endpointGitHash', { hash: data.gitHash });
      return t('troubleshoot.endpointKeys', { count: Object.keys(data).length });
    }
    return String(data);
  }
  return t('troubleshoot.endpointText', { length: String(data).length });
}

/** 检测单个资源。 */
async function checkEndpoint(item) {
  const started = performance.now();
  const finish = (status, detail) => ({
    name: t(`troubleshoot.endpoint.${item.key}`),
    status,
    duration: `${Math.round(performance.now() - started)} ms`,
    detail,
  });
  try {
    if (item.type === 'head') {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(item.url, { method: 'HEAD', signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return finish('pass', t('troubleshoot.endpointHeadOk'));
      } finally {
        window.clearTimeout(timer);
      }
    }
    const data = item.type === 'json'
      ? await getJSON(item.url, { timeoutMs: 8000, cache: false })
      : await getText(item.url, { timeoutMs: 8000, cache: false });
    return finish('pass', describePayload(item.type, data));
  } catch (error) {
    return finish('fail', error?.message || String(error));
  }
}

/** 并发检测所有资源。 */
function checkEndpoints() {
  return Promise.all(ENDPOINTS.map((item) => checkEndpoint(item)));
}

/** 失败时复制文本的降级方案。 */
function fallbackCopyText(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

/**
 * 排障页 controller。
 * 负责执行环境、架构、依赖、数据源与存储检测，并把结果交给 view 渲染。
 */
export function createTroubleshootController(elements) {
  const state = {
    envRows: [],
    features: [],
    system: null,
    activeUa: '',
    customUa: false,
    endpoints: [],
    storage: [],
    finishedAt: null,
  };
  let runId = 0;
  let inputInitialized = false;

  /** 回写 UA 输入框并同步 MDUI 浮动标签状态。 */
  function setUaInput(value) {
    if (!elements.uaInput) return;
    elements.uaInput.value = value;
    elements.uaInput.closest('.mdui-textfield')?.classList.toggle('mdui-textfield-not-empty', Boolean(value));
  }

  function renderLoading() {
    renderTableStatus(elements.summaryBody, 2, 'loading', t('common.loading'));
    renderTableStatus(elements.envBody, 2, 'loading', t('common.loading'));
    renderTableStatus(elements.archSummaryBody, 2, 'loading', t('common.loading'));
    renderTableStatus(elements.archRulesBody, 3, 'loading', t('common.loading'));
    renderTableStatus(elements.featureBody, 3, 'loading', t('common.loading'));
    renderTableStatus(elements.endpointBody, 4, 'loading', t('troubleshoot.endpointLoading'));
    renderTableStatus(elements.storageBody, 3, 'loading', t('common.loading'));
  }

  function renderEnv() {
    renderKeyValueRows(elements.envBody, state.envRows);
    setupStickyTable(elements.envWrapper);
  }

  function renderFeatures() {
    renderFeatureRows(elements.featureBody, state.features);
    setupStickyTable(elements.featureWrapper);
  }

  function updateFeature(key, status, detail) {
    const item = state.features.find((feature) => feature.key === key);
    if (item) {
      item.status = status;
      item.detail = detail;
    }
  }

  function renderArchitecture(ua, system) {
    const result = system?.fullResult || {};
    const cpuArchitecture = result.cpu?.architecture || navigator.platform || '';
    const uaParserLoaded = typeof window.UAParser === 'function';
    const deviceParts = [result.device?.vendor, result.device?.model, result.device?.type].filter(Boolean);
    const rows = [
      {
        label: t('troubleshoot.archSummary.uaParser'),
        value: t(uaParserLoaded ? 'troubleshoot.archSummary.loaded' : 'troubleshoot.archSummary.notLoaded'),
      },
      {
        label: t('troubleshoot.archSummary.parsedTarget'),
        value: t(state.customUa ? 'troubleshoot.archSummary.custom' : 'troubleshoot.archSummary.using'),
      },
      { label: t('troubleshoot.archSummary.os'), value: formatNamedVersion(result.os) || t('common.unknown') },
      { label: t('troubleshoot.archSummary.browser'), value: formatNamedVersion(result.browser) || t('common.unknown') },
      { label: t('troubleshoot.archSummary.device'), value: deviceParts.join(' ') || t('common.unknown') },
      { label: t('troubleshoot.archSummary.cpu'), value: result.cpu?.architecture || t('common.unknown') },
      { label: t('troubleshoot.archSummary.source'), value: cpuArchitecture || t('common.unknown') },
      {
        label: t('troubleshoot.archSummary.matched'),
        value: system?.matchedArchitecture || t('troubleshoot.archSummary.noMatch'),
      },
    ];
    renderKeyValueRows(elements.archSummaryBody, rows);

    const rules = ARCHITECTURE_RULES.map(({ pattern, name }) => ({
      source: String(pattern),
      name,
      hit: Boolean(cpuArchitecture) && pattern.test(cpuArchitecture),
    }));
    renderArchRulesRows(elements.archRulesBody, rules);
    setupStickyTable(elements.archRulesWrapper);

    renderArchMessages(elements.archMessages, buildSystemMessages(system));
    renderText(elements.uaRaw, ua || navigator.userAgent);
    renderText(elements.uaParseResult, safeStringify(result));
    const uaData = (() => {
      try {
        const data = navigator.userAgentData;
        if (!data) return null;
        return typeof data.toJSON === 'function' ? data.toJSON() : { brands: data.brands, mobile: data.mobile, platform: data.platform };
      } catch {
        return null;
      }
    })();
    renderText(elements.uaData, uaData ? safeStringify(uaData) : t('troubleshoot.none'));
  }

  function renderEndpoints() {
    renderEndpointRows(elements.endpointBody, state.endpoints);
    setupStickyTable(elements.endpointWrapper);
  }

  function renderStorage() {
    renderStorageRows(elements.storageBody, state.storage);
    if (elements.storagePanel?.classList.contains('mdui-panel-item-open')) {
      setupStickyTable(elements.storageWrapper);
    }
  }

  function renderSummary() {
    const featureCounts = state.features.reduce((counts, feature) => {
      if (feature.status === 'pass') counts.pass += 1;
      else if (feature.status === 'fail') counts.fail += 1;
      else if (feature.status === 'warn') counts.warn += 1;
      return counts;
    }, { pass: 0, fail: 0, warn: 0 });
    const endpointOk = state.endpoints.filter((item) => item.status === 'pass').length;
    const localLabel = t('troubleshoot.storageAreaLocal');
    const sessionLabel = t('troubleshoot.storageAreaSession');
    const localCount = state.storage.filter((item) => item.area === localLabel).length;
    const sessionCount = state.storage.filter((item) => item.area === sessionLabel).length;
    const result = state.system?.fullResult || {};
    const uaParserLoaded = typeof window.UAParser === 'function';
    let archText;
    if (!uaParserLoaded) archText = t('troubleshoot.summary.uaParserMissing');
    else if (state.system?.matchedArchitecture) archText = t('troubleshoot.summary.archMatched', { arch: state.system.matchedArchitecture });
    else archText = t('troubleshoot.summary.archNoMatch');
    const timeText = state.finishedAt
      ? state.finishedAt.toLocaleString(getCurrentLang())
      : t('common.unknown');
    const rows = [
      {
        label: t('troubleshoot.summary.env'),
        value: t('troubleshoot.summary.envResult', {
          browser: formatNamedVersion(result.browser) || t('common.unknown'),
          os: formatNamedVersion(result.os) || t('common.unknown'),
        }),
      },
      { label: t('troubleshoot.summary.arch'), value: archText },
      {
        label: t('troubleshoot.summary.features'),
        value: t('troubleshoot.summary.featuresResult', {
          pass: featureCounts.pass,
          fail: featureCounts.fail,
          warn: featureCounts.warn,
        }),
      },
      {
        label: t('troubleshoot.summary.endpoints'),
        value: t('troubleshoot.summary.endpointsResult', {
          ok: endpointOk,
          total: state.endpoints.length,
        }),
      },
      {
        label: t('troubleshoot.summary.storage'),
        value: t('troubleshoot.summary.storageResult', { local: localCount, session: sessionCount }),
      },
      { label: t('troubleshoot.updatedAt'), value: timeText },
    ];
    renderKeyValueRows(elements.summaryBody, rows);
    setupStickyTable(elements.summaryWrapper);
  }

  async function load() {
    const currentRun = ++runId;
    state.finishedAt = null;
    renderLoading();
    const endpointPromise = checkEndpoints();
    const fontsPromise = waitForFonts();

    state.envRows = collectEnvRows();
    state.features = collectFeatures();
    state.system = detectSystemInfo();
    state.activeUa = navigator.userAgent;
    state.customUa = false;
    renderEnv();
    renderFeatures();
    renderArchitecture(state.activeUa, state.system);
    if (!inputInitialized) {
      inputInitialized = true;
      setUaInput(navigator.userAgent);
    }

    // 字体可能尚未就绪：等字体稳定后静默刷新图标字体检测项，不阻塞其余检测。
    fontsPromise.then(() => {
      if (currentRun !== runId) return;
      const iconsOk = Boolean(document.fonts?.check?.('24px "Material Icons"'));
      const item = state.features.find((feature) => feature.key === 'materialIcons');
      if (item) {
        item.status = iconsOk ? 'pass' : 'warn';
        item.detail = t(iconsOk ? 'troubleshoot.featureDetail.iconsOk' : 'troubleshoot.featureDetail.iconsFail');
        renderFeatures();
        if (state.finishedAt) renderSummary();
      }
    });

    const endpoints = await endpointPromise;
    if (currentRun !== runId) return;
    state.endpoints = endpoints;
    state.storage = [
      ...collectStorageArea('localStorage', t('troubleshoot.storageAreaLocal')),
      ...collectStorageArea('sessionStorage', t('troubleshoot.storageAreaSession')),
    ];
    state.finishedAt = new Date();
    renderEndpoints();
    renderStorage();
    renderSummary();
  }

  function parseCustomUa(value) {
    const ua = String(value ?? '').trim() || navigator.userAgent;
    if (typeof window.UAParser !== 'function') {
      showSnackbar(t('troubleshoot.archSummary.notLoaded'));
      return;
    }
    let system;
    try {
      const result = new window.UAParser(ua).getResult();
      const cpuArchitecture = result.cpu?.architecture || navigator.platform || '';
      system = { fullResult: result, matchedArchitecture: matchArchitecture(cpuArchitecture) };
    } catch (error) {
      logError(error, t('troubleshoot.title'));
      showSnackbar(error.message || String(error));
      return;
    }
    state.system = system;
    state.activeUa = ua;
    state.customUa = ua !== navigator.userAgent;
    renderArchitecture(ua, system);
    renderSummary();
  }

  function resetCustomUa() {
    setUaInput(navigator.userAgent);
    parseCustomUa(navigator.userAgent);
  }

  async function testLazyContent() {
    const resultEl = elements.lazyResult;
    try {
      const fragment = await createSafeContent(
        '# Test\n\n**bold** <script>alert(1)</script>\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
        { type: 'md' },
      );
      const ok = !fragment.querySelector('script')
        && Boolean(fragment.querySelector('h1'))
        && Boolean(fragment.querySelector('strong'))
        && Boolean(fragment.querySelector('table'));
      const detail = t(ok ? 'troubleshoot.featureDetail.lazyOk' : 'troubleshoot.featureDetail.lazyFail', {
        message: ok ? '' : 'unexpected content',
      });
      updateFeature('lazyContent', ok ? 'pass' : 'fail', detail);
      renderFeatures();
      renderSummary();
      renderText(resultEl, t('troubleshoot.lazyResult', { message: detail }));
    } catch (error) {
      const detail = t('troubleshoot.featureDetail.lazyFail', { message: error?.message || String(error) });
      updateFeature('lazyContent', 'fail', detail);
      renderFeatures();
      renderSummary();
      renderText(resultEl, t('troubleshoot.lazyResult', { message: detail }));
    }
  }

  function testToast() {
    showToast(`<i class="mdui-icon material-icons">build</i>${escapeHtml(t('troubleshoot.toastText'))}`);
  }

  function testSnackbar() {
    showSnackbar(t('troubleshoot.snackbarText'));
  }

  function buildReport() {
    const lines = [];
    lines.push(t('troubleshoot.title'));
    lines.push(`${t('troubleshoot.updatedAt')}: ${state.finishedAt ? state.finishedAt.toLocaleString(getCurrentLang()) : t('common.unknown')}`);
    lines.push('');
    lines.push(`[${t('troubleshoot.envTitle')}]`);
    state.envRows.forEach(({ label, value }) => lines.push(`${label}: ${value}`));
    lines.push('');
    lines.push(`[${t('troubleshoot.archTitle')}]`);
    lines.push(`${t('troubleshoot.archSummary.parsedTarget')}: ${t(state.customUa ? 'troubleshoot.archSummary.custom' : 'troubleshoot.archSummary.using')}`);
    lines.push(`${t('troubleshoot.archSummary.matched')}: ${state.system?.matchedArchitecture || t('troubleshoot.archSummary.noMatch')}`);
    lines.push(`${t('troubleshoot.rawUa')}:`);
    lines.push(state.activeUa || navigator.userAgent);
    lines.push(`${t('troubleshoot.parseResult')}:`);
    lines.push(safeStringify(state.system?.fullResult || {}));
    lines.push('');
    lines.push(`[${t('troubleshoot.featureTitle')}]`);
    state.features.forEach(({ name, status, detail }) => lines.push(`[${status}] ${name}: ${detail}`));
    lines.push('');
    lines.push(`[${t('troubleshoot.endpointTitle')}]`);
    state.endpoints.forEach(({ name, status, duration, detail }) => lines.push(`[${status}] ${name} (${duration}): ${detail}`));
    return lines.join('\n');
  }

  async function copyReport() {
    const text = buildReport();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showSnackbar(t('troubleshoot.copySuccess'));
        return;
      }
    } catch {
      // 剪贴板 API 被拒绝时走降级方案。
    }
    if (fallbackCopyText(text)) {
      showSnackbar(t('troubleshoot.copySuccess'));
    } else {
      showSnackbar(t('troubleshoot.copyFailed'));
    }
  }

  function bindStoragePanel() {
    elements.storagePanel?.addEventListener('open.mdui.panel', () => {
      requestAnimationFrame(() => setupStickyTable(elements.storageWrapper));
    });
  }

  return { load, parseCustomUa, resetCustomUa, testLazyContent, testToast, testSnackbar, copyReport, bindStoragePanel };
}

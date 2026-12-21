import { createTroubleshootView } from '../views/troubleshootView.js';
import { getJSON, getText } from '../http/client.js';
import { t } from '../common/i18n.js';
import {
  formatBytes,
  collectEnvironment,
  collectUAParser,
  formatUAParserRows,
  collectStorageChecks,
  collectDependencyChecks,
  collectFeatureChecks,
  collectAsyncFeatureChecks,
} from '../domain/troubleshoot.js';

/**
 * 排障页 controller。
 * 组织各项检测、汇总状态、生成诊断报告，并把结果交给 view 渲染。
 */

const DATA_ENDPOINTS = [
  { url: '/data/software.json', type: 'json', expect: 'array' },
  { url: '/data/tag.json', type: 'json', expect: 'array' },
  { url: '/data/mirror.json', type: 'json', expect: 'array' },
  { url: '/data/setting.json', type: 'json', expect: 'array' },
  { url: '/data/friends.json', type: 'json', expect: 'array' },
  { url: '/data/feedback.json', type: 'json', expect: 'array' },
  { url: '/data/contribute.json', type: 'json', expect: 'array' },
  { url: '/data/usedProj.json', type: 'json', expect: 'array' },
  { url: '/data/verInfo.json', type: 'json', expect: 'object' },
  { url: '/data/announcement.html', type: 'text' },
  { url: '/data/drawer.html', type: 'text' },
  { url: '/data/sponsorRemind.html', type: 'text' },
];

const CDN_ENDPOINTS = [
  { url: 'https://unpkg.com/mdui@1.0.2/dist/css/mdui.min.css', warnOnly: true },
  { url: 'https://cdn.jsdelivr.net/npm/ua-parser-js@2.0.7/dist/ua-parser.pack.min.js', warnOnly: true },
  { url: 'https://sdk.51.la/js-sdk-pro.min.js', warnOnly: true },
  { url: 'https://github.com/XiaoluoFoxington/FCL.downsite.NEW', warnOnly: true },
];

const PROBE_TIMEOUT_MS = 8000;

/**
 * 跨域/外链可达性探测。
 * fetch 本身不读取响应内容，只用于判断能否完成网络请求；
 * 受 CORS/opaque 响应限制，只能判断“可达/不可达”，无法得到状态码。
 * @param {string} url 待探测地址
 * @param {number} [timeoutMs]
 * @returns {Promise<{ok: boolean, reason?: string, ms: number}>}
 */
async function probeUrl(url, timeoutMs = PROBE_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();
  try {
    const response = await fetch(url, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    try {
      response.body?.cancel();
    } catch (_) {
      // 忽略取消响应体的异常
    }
    return { ok: true, ms: Math.round(performance.now() - start) };
  } catch (_) {
    if (controller.signal.aborted) {
      return { ok: false, reason: 'timeout', ms: timeoutMs };
    }
    return { ok: false, reason: 'network', ms: Math.round(performance.now() - start) };
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 复制文本到剪贴板，失败时回退到 execCommand。
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    // 继续尝试回退方案
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

/**
 * 读取当前事件捕获列表。
 * @returns {Array<object>}
 */
function getRuntimeEvents() {
  return Array.isArray(window.__xfTroubleshootEvents) ? window.__xfTroubleshootEvents.slice() : [];
}

/**
 * 将检查项集合汇总为各状态数量。
 * @param {Object<string, Array<object>>} sections
 * @returns {{pass: number, warn: number, fail: number}}
 */
function summarize(sections) {
  const counts = { pass: 0, warn: 0, fail: 0 };
  Object.values(sections).forEach((checks) => {
    (checks || []).forEach((check) => {
      if (check.status in counts) counts[check.status] += 1;
    });
  });
  return counts;
}

/**
 * 生成纯文本诊断报告。
 * @param {object} data 最新采集数据
 * @returns {string}
 */
function buildReport(data) {
  const lines = [];
  lines.push(`FCL 下载站 - ${t('troubleshoot.section.summary')}`);
  lines.push(`生成时间: ${new Date().toISOString()}`);
  lines.push(`页面: ${location.href}`);
  lines.push('');
  lines.push(`[${t('troubleshoot.section.ua')}]`);
  lines.push(`UA: ${data.uaInfo.ua}`);
  lines.push(data.uaInfo.error || JSON.stringify(data.uaInfo.result, null, 2));
  lines.push('');
  lines.push(`[${t('troubleshoot.section.environment')}]`);
  data.env.rows.forEach((row) => lines.push(`${row.label}: ${row.value}`));
  lines.push(`${t('troubleshoot.env.viewport')}: ${data.env.viewport}`);
  lines.push('');

  const sectionNames = {
    dependencies: 'troubleshoot.section.dependencies',
    storage: 'troubleshoot.section.storage',
    localNetwork: 'troubleshoot.network.local',
    cdnNetwork: 'troubleshoot.network.cdn',
    mirrorNetwork: 'troubleshoot.network.mirrors',
    features: 'troubleshoot.section.features',
  };
  Object.entries(sectionNames).forEach(([key, titleKey]) => {
    lines.push(`[${t(titleKey)}]`);
    (data.sections[key] || []).forEach((check) => {
      lines.push(`- [${t(`troubleshoot.status.${check.status}`)}] ${check.label}: ${check.detail || ''}`);
    });
    lines.push('');
  });

  if (data.storage) {
    lines.push(`[${t('troubleshoot.storage.preferences')}]`);
    if (data.storage.preferences.length === 0) lines.push(t('troubleshoot.storage.noPreferences'));
    data.storage.preferences.forEach((item) => lines.push(`${item.key}=${item.value}`));
    lines.push(`${t('troubleshoot.storage.theme')}: ${data.storage.themeValue}`);
    lines.push(`${t('troubleshoot.storage.language')}: ${data.storage.languageValue}`);
    lines.push('');
  }

  lines.push(`[${t('troubleshoot.section.events')}]`);
  if (data.events.length === 0) {
    lines.push(t('troubleshoot.events.empty'));
  } else {
    data.events.forEach((event) => lines.push(`- [${t(`troubleshoot.events.${event.type}`)}] ${event.time} ${event.message} ${event.detail || ''}`));
  }
  return lines.join('\n');
}

/**
 * 创建排障页 controller。
 * @param {{container: HTMLElement}} elements
 */
export function createTroubleshootController({ elements }) {
  const sections = {};
  let storageData = null;
  let envData = null;
  let uaInfo = null;
  let running = false;

  const view = createTroubleshootView(elements.container, {
    onRunAll: () => runAll(),
    onCopyUa: async () => {
      const ok = await copyText(uaInfo?.ua || navigator.userAgent || '');
      showToastMessage(ok ? t('troubleshoot.copied') : t('troubleshoot.copyFailed'));
    },
    onCopyReport: async () => {
      const ok = await copyText(buildReport(getSnapshot()));
      showToastMessage(ok ? t('troubleshoot.copied') : t('troubleshoot.copyFailed'));
    },
    onDownloadReport: () => {
      const blob = new Blob([buildReport(getSnapshot())], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      link.href = url;
      link.download = `fcl-troubleshoot-${stamp}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onClearEvents: () => {
      window.__xfTroubleshootEvents = [];
      view.renderEvents(getRuntimeEvents());
      refreshReport();
    },
  });

  function getSnapshot() {
    return {
      uaInfo: uaInfo || collectUAParser(),
      env: envData || collectEnvironment(),
      storage: storageData,
      sections,
      events: getRuntimeEvents(),
    };
  }

  function refreshReport() {
    view.setReport(buildReport(getSnapshot()));
  }

  function commitSection(name, checks) {
    sections[name] = checks;
    view.setSummary(summarize(sections));
    refreshReport();
  }

  function showToastMessage(message) {
    const existing = document.querySelector('.xf-ts-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = 'xf-ts-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), 1800);
  }

  async function testDataEndpoint(endpoint) {
    const start = performance.now();
    try {
      if (endpoint.type === 'json') {
        const data = await getJSON(endpoint.url, { cache: false, timeoutMs: PROBE_TIMEOUT_MS });
        const ms = Math.round(performance.now() - start);
        const validShape = endpoint.expect === 'array' ? Array.isArray(data) : (data && typeof data === 'object');
        const size = formatBytes(new Blob([JSON.stringify(data)]).size);
        return {
          label: endpoint.url,
          status: validShape ? 'pass' : 'warn',
          detail: validShape
            ? t('troubleshoot.network.okSize', { ms, size })
            : t('troubleshoot.network.jsonInvalid'),
        };
      }
      const text = await getText(endpoint.url, { cache: false, timeoutMs: PROBE_TIMEOUT_MS });
      const ms = Math.round(performance.now() - start);
      return {
        label: endpoint.url,
        status: text.length > 0 ? 'pass' : 'warn',
        detail: t('troubleshoot.network.okSize', { ms, size: formatBytes(new Blob([text]).size) }),
      };
    } catch (error) {
      return {
        label: endpoint.url,
        status: 'fail',
        detail: error?.message || t('troubleshoot.network.networkError'),
      };
    }
  }

  async function testCdnEndpoint(endpoint) {
    const result = await probeUrl(endpoint.url);
    if (result.ok) {
      return {
        label: endpoint.url,
        status: 'pass',
        detail: t('troubleshoot.network.ok', { ms: result.ms }),
      };
    }
    const reason = result.reason === 'timeout'
      ? t('troubleshoot.network.timeout', { ms: PROBE_TIMEOUT_MS })
      : t('troubleshoot.network.unreachable');
    return {
      label: endpoint.url,
      status: endpoint.warnOnly ? 'warn' : 'fail',
      detail: reason,
    };
  }

  async function testMirror(mirror) {
    if (mirror.disabled) {
      return { label: `${mirror.name} (${mirror.baseUrl})`, status: 'info', detail: t('troubleshoot.network.disabled') };
    }
    if (!mirror.baseUrl) {
      return { label: mirror.name || `#${mirror.id}`, status: 'warn', detail: t('troubleshoot.network.skipped') };
    }
    const result = await probeUrl(mirror.baseUrl);
    if (result.ok) {
      return {
        label: `${mirror.name} (${mirror.baseUrl})`,
        status: 'pass',
        detail: t('troubleshoot.network.ok', { ms: result.ms }),
      };
    }
    return {
      label: `${mirror.name} (${mirror.baseUrl})`,
      status: result.reason === 'timeout' ? 'fail' : 'warn',
      detail: result.reason === 'timeout'
        ? t('troubleshoot.network.timeout', { ms: PROBE_TIMEOUT_MS })
        : t('troubleshoot.network.unreachable'),
    };
  }

  async function runMirrors() {
    let mirrors = [];
    try {
      mirrors = await getJSON('/data/mirror.json', { cache: false, timeoutMs: PROBE_TIMEOUT_MS });
      if (!Array.isArray(mirrors)) mirrors = [];
    } catch (_) {
      commitSection('mirrorNetwork', [{
        label: '/data/mirror.json',
        status: 'fail',
        detail: t('troubleshoot.network.networkError'),
      }]);
      return;
    }
    const checks = await Promise.all(mirrors.map((mirror) => testMirror(mirror)));
    commitSection('mirrorNetwork', checks);
  }

  async function runAll() {
    if (running) return;
    running = true;
    view.setRunning(true);

    // 同步环境采集，先渲染，避免用户等待网络探测时页面空白。
    uaInfo = collectUAParser();
    view.renderUA({ ...uaInfo, rows: formatUAParserRows(uaInfo.result) });
    envData = collectEnvironment();
    view.renderEnvironment(envData);

    const dependencyResult = collectDependencyChecks();
    view.renderDependencies(dependencyResult.checks);
    sections.dependencies = dependencyResult.checks;

    storageData = collectStorageChecks();
    view.renderStorage(storageData);

    view.renderEvents(getRuntimeEvents());

    // 浏览器功能（含异步存储配额估算）
    const syncFeatureChecks = collectFeatureChecks();
    view.renderFeatures([...syncFeatureChecks, { label: t('troubleshoot.features.storageEstimate'), status: 'running', detail: '' }]);
    const asyncFeatureChecks = await collectAsyncFeatureChecks();
    const featureChecks = [...syncFeatureChecks, ...asyncFeatureChecks];
    view.renderFeatures(featureChecks);
    commitSection('features', featureChecks);

    // 网络探测并行执行，各分区完成后立即渲染。
    const localPromise = Promise.all(DATA_ENDPOINTS.map((endpoint) => testDataEndpoint(endpoint)))
      .then((checks) => {
        view.renderLocalNetwork(checks);
        commitSection('localNetwork', checks);
      });
    const cdnPromise = Promise.all(CDN_ENDPOINTS.map((endpoint) => testCdnEndpoint(endpoint)))
      .then((checks) => {
        view.renderCdnNetwork(checks);
        commitSection('cdnNetwork', checks);
      });
    const mirrorPromise = runMirrors();

    await Promise.all([localPromise, cdnPromise, mirrorPromise]);

    view.renderEvents(getRuntimeEvents());
    view.setRunning(false);
    view.setSummary(summarize(sections));
    refreshReport();
    running = false;
  }

  return {
    start() {
      view.renderEvents(getRuntimeEvents());
      refreshReport();
      runAll();
    },
  };
}

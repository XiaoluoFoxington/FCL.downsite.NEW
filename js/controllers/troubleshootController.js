import { createTroubleshootView } from '../views/troubleshootView.js';
import { getJSON } from '../http/client.js';
import { t } from '../common/i18n.js';
import {
  collectEnvironment,
  collectUAParser,
  formatUAParserRows,
  collectStorageChecks,
  collectDependencyChecks,
  collectFeatureChecks,
} from '../domain/troubleshoot.js';

/**
 * 排障页 controller。
 * 组织各项检测、汇总状态、生成诊断报告，并把结果交给 view 渲染。
 */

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

    // 站点实际用到的浏览器能力
    const featureChecks = collectFeatureChecks();
    view.renderFeatures(featureChecks);
    commitSection('features', featureChecks);

    // 仅保留线路探测这一项网络请求
    await runMirrors();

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

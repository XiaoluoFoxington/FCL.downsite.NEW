import { createTroubleshootController } from './controllers/troubleshootController.js';

/**
 * 排障页入口。
 * 页面加载后自动执行一次检测，按钮用于重新检测、解析自定义 UA、测试依赖与复制报告。
 */
document.addEventListener('DOMContentLoaded', () => {
  const elements = {
    summaryBody: document.getElementById('ts-summary-body'),
    summaryWrapper: document.getElementById('ts-summary-wrapper'),
    envBody: document.getElementById('ts-env-body'),
    envWrapper: document.getElementById('ts-env-wrapper'),
    archSummaryBody: document.getElementById('ts-arch-summary-body'),
    archRulesBody: document.getElementById('ts-arch-rules-body'),
    archRulesWrapper: document.getElementById('ts-arch-rules-wrapper'),
    archMessages: document.getElementById('ts-arch-messages'),
    uaInput: document.getElementById('ts-ua-input'),
    uaRaw: document.getElementById('ts-ua-raw'),
    uaParseResult: document.getElementById('ts-ua-parse-result'),
    uaData: document.getElementById('ts-ua-data'),
    featureBody: document.getElementById('ts-feature-body'),
    featureWrapper: document.getElementById('ts-feature-wrapper'),
    lazyResult: document.getElementById('ts-lazy-result'),
    endpointBody: document.getElementById('ts-endpoint-body'),
    endpointWrapper: document.getElementById('ts-endpoint-wrapper'),
    storageBody: document.getElementById('ts-storage-body'),
    storageWrapper: document.getElementById('ts-storage-wrapper'),
    storagePanel: document.getElementById('ts-storage-panel'),
  };
  if (!elements.summaryBody) return;

  const controller = createTroubleshootController(elements);
  controller.bindStoragePanel();
  controller.load();

  document.getElementById('ts-refresh-btn')?.addEventListener('click', () => controller.load());
  document.getElementById('ts-copy-btn')?.addEventListener('click', () => controller.copyReport());
  document.getElementById('ts-ua-parse-btn')?.addEventListener('click', () => controller.parseCustomUa(elements.uaInput?.value));
  document.getElementById('ts-ua-reset-btn')?.addEventListener('click', () => controller.resetCustomUa());
  document.getElementById('ts-ua-input')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      controller.parseCustomUa(elements.uaInput.value);
    }
  });
  document.getElementById('ts-ua-input')?.addEventListener('input', (event) => {
    event.target.closest('.mdui-textfield')?.classList.toggle('mdui-textfield-not-empty', Boolean(event.target.value));
  });
  document.getElementById('ts-endpoint-retry-btn')?.addEventListener('click', () => controller.load());
  document.getElementById('ts-test-lazy-btn')?.addEventListener('click', () => controller.testLazyContent());
  document.getElementById('ts-test-toast-btn')?.addEventListener('click', () => controller.testToast());
  document.getElementById('ts-test-snackbar-btn')?.addEventListener('click', () => controller.testSnackbar());
});

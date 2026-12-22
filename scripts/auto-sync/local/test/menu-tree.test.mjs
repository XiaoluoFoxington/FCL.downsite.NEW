// menu-tree.test.mjs — 托盘右键菜单的层级契约
//
// 需求来源：用户给定的菜单树（.tmp/新建文件.txt）。
// 这里直接启动 tray.ps1 -TestMenu 导出真实菜单树再断言，
// 不再只检查脚本能否解析——平铺、挪位、丢外层都会让测试失败。
//
// 只在 Windows 上运行；GHA 不跑本目录测试。
//
// 注意：带配置预览的菜单项文本是「设定XXX(预览值)…」格式（如「设定SSID(未设定)…」
// 「设定间隔(10min)…」），预览值会随默认配置变化。这类项一律用前缀断言，
// 只有开关/单选等固定文本才做精确 deepEqual。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRAY = path.resolve(HERE, '..', 'tray.ps1');
const SKIP = process.platform !== 'win32';

/** 运行 -TestMenu 并解析 JSON 菜单树（不读写用户 config.json / state.json） */
function readMenuTree() {
  const result = spawnSync(
    'powershell.exe',
    ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', TRAY, '-TestMenu'],
    { encoding: 'utf8', windowsHide: true, timeout: 120000 },
  );
  assert.equal(result.status, 0, `tray.ps1 -TestMenu 退出码异常：${result.stderr || ''}`);
  const text = String(result.stdout || '').trim();
  assert.ok(text, '没有输出菜单树');
  return JSON.parse(text);
}

/** 把菜单树拍平成 "父/子/孙" 路径列表（不含分隔线） */
function flatten(nodes, prefix = '', out = []) {
  for (const node of nodes) {
    if (node === '---') continue;
    const text = typeof node === 'string' ? node : node.Text;
    const full = prefix ? `${prefix}/${text}` : text;
    out.push(full);
    if (typeof node === 'object' && Array.isArray(node.Children)) flatten(node.Children, full, out);
  }
  return out;
}

/** 某个菜单节点（按完整路径）的子项文本数组；不存在则返回 null */
function childrenOf(nodes, target, prefix = '') {
  for (const node of nodes) {
    if (node === '---') continue;
    const text = typeof node === 'string' ? node : node.Text;
    const full = prefix ? `${prefix}/${text}` : text;
    if (full === target) return typeof node === 'object' ? node.Children.map((c) => (typeof c === 'string' ? c : c.Text)) : [];
    if (typeof node === 'object' && Array.isArray(node.Children)) {
      const found = childrenOf(node.Children, target, full);
      if (found) return found;
    }
  }
  return null;
}

/** 某个子菜单里是否存在以 prefix 开头的子项（用于带配置预览的项） */
function hasChildStartingWith(nodes, target, prefix) {
  const children = childrenOf(nodes, target);
  return children !== null && children.some((t) => t.startsWith(prefix));
}

test('真实菜单树：顶层结构', { skip: SKIP }, () => {
  const tree = readMenuTree();
  const top = tree.filter((n) => n !== '---').map((n) => (typeof n === 'string' ? n : n.Text));

  assert.equal(top[0], 'fdn-autosync-tray', '首项应为程序名');
  assert.ok(top.includes('立即同步'), '缺少「立即同步」');
  assert.ok(top.includes('暂停自动同步'), '缺少「暂停自动同步」');
  assert.ok(top.includes('锁定'), '缺少「锁定」');
  assert.ok(top.includes('浏览'), '缺少「浏览」子菜单');
  assert.ok(top.includes('配置'), '缺少「配置」子菜单');
  assert.ok(top.includes('重启') && top.includes('退出'), '缺少「重启」/「退出」');

  // 配置文件与日志文件夹必须收在「浏览」里，不能同时出现在顶层
  assert.ok(!top.includes('配置文件'), '顶层不应出现「配置文件」，应在「浏览」下');
  assert.ok(!top.includes('日志文件夹'), '顶层不应出现「日志文件夹」，应在「浏览」下');
});

test('真实菜单树：浏览只含配置文件与日志文件夹', { skip: SKIP }, () => {
  const tree = readMenuTree();
  assert.deepEqual(childrenOf(tree, '浏览'), ['配置文件', '日志文件夹']);
});

test('真实菜单树：托盘外观 → 图标 保留嵌套，调度项收进「调度与启动」', { skip: SKIP }, () => {
  const tree = readMenuTree();
  assert.deepEqual(childrenOf(tree, '配置/托盘外观/图标'), ['选择图片…', '重置']);

  const scheduling = childrenOf(tree, '配置/调度与启动');
  assert.ok(scheduling.includes('开机自启'), '调度与启动下缺「开机自启」');
  assert.ok(scheduling.includes('启动后同步一次'), '调度与启动下缺「启动后同步一次」');
  // 图标项不得被平铺到「托盘外观」层
  assert.ok(!scheduling.includes('选择图片…'), '「选择图片…」不应出现在「调度与启动」下');
  assert.ok(!scheduling.includes('重置'), '「重置」不应出现在「调度与启动」下');
  // 旧的「部署」分组已按执行位置拆散，不应再存在
  assert.equal(childrenOf(tree, '配置/部署'), null, '「部署」分组应已移除');
});

test('真实菜单树：调度与启动收纳全部 tray 侧（round 外）配置', { skip: SKIP }, () => {
  const tree = readMenuTree();
  const scheduling = childrenOf(tree, '配置/调度与启动');
  assert.deepEqual(
    scheduling,
    ['开机自启', '启动后同步一次', '设定间隔', '设定预期失败重试', '唤醒后补跑', '会话自动更新'],
    '调度与启动下应依次为：开机自启 / 启动后同步一次 / 间隔 / 预期失败重试 / 唤醒补跑 / 会话自动更新',
  );
  assert.deepEqual(
    childrenOf(tree, '配置/调度与启动/会话自动更新'),
    ['关闭', '剩 30 天时', '剩 10 天时', '剩 1 天时'],
  );
});

test('真实菜单树：准备阶段保留「无网时连指定WiFi」外层', { skip: SKIP }, () => {
  const tree = readMenuTree();
  const prepare = childrenOf(tree, '配置/准备阶段');
  // GH 检查在 round.ps1 里是独立 check 阶段，已移出准备阶段
  assert.deepEqual(prepare, ['无网时连指定WiFi'], '准备阶段下应只剩 WiFi 外套');

  const wifi = childrenOf(tree, '配置/准备阶段/无网时连指定WiFi');
  assert.ok(wifi.includes('总开关'), 'WiFi 设置缺「总开关」');
  assert.ok(hasChildStartingWith(tree, '配置/准备阶段/无网时连指定WiFi', '设定SSID'), '缺「设定SSID」');
  assert.ok(hasChildStartingWith(tree, '配置/准备阶段/无网时连指定WiFi', '设定密码'), '缺「设定密码」');
  assert.ok(wifi.includes('优先使用已保存密码'), '缺「优先使用已保存密码」');
  assert.ok(wifi.includes('不检查网络，总是连'), '缺「不检查网络，总是连」');
  assert.ok(wifi.includes('失败时跳过整次'), '缺「失败时跳过整次」');
  const profileName = childrenOf(tree, '配置/准备阶段/无网时连指定WiFi/配置文件名');
  assert.ok(profileName !== null, '缺「配置文件名」子菜单');
  assert.ok(profileName.includes('随机'), '配置文件名缺「随机」');
  assert.ok(profileName.includes('跟随SSID'), '配置文件名缺「跟随SSID」');
  assert.ok(profileName.includes('自定义'), '配置文件名缺「自定义」');
  assert.ok(hasChildStartingWith(tree, '配置/准备阶段/无网时连指定WiFi/配置文件名', '设定自定义名称'), '缺「设定自定义名称」');
});

test('真实菜单树：GH可达性检查升为独立 check阶段', { skip: SKIP }, () => {
  const tree = readMenuTree();
  const all = flatten(tree);

  // round.ps1 里 check 是独立阶段，菜单不再嵌在「准备阶段」下
  assert.ok(all.includes('配置/check阶段/总开关'), 'check阶段缺「总开关」');
  assert.ok(hasChildStartingWith(tree, '配置/check阶段', '设定尝试次数'), 'check阶段缺「设定尝试次数」');
  assert.ok(hasChildStartingWith(tree, '配置/check阶段', '设定尝试间隔'), 'check阶段缺「设定尝试间隔」');
  assert.ok(!all.includes('配置/准备阶段/GH可达性检查'), 'GH 检查不应再收在准备阶段下');
});

test('真实菜单树：各阶段与结束阶段的层级', { skip: SKIP }, () => {
  const tree = readMenuTree();
  const all = flatten(tree);

  // 文件里写的是小写英文 + 中文小标题，不能擅自改成「Pull 阶段」
  assert.ok(all.includes('配置/pull阶段'), 'pull 阶段标题应为「pull阶段」');
  assert.ok(all.includes('配置/pull阶段/变基模式/rebase'));
  assert.ok(all.includes('配置/pull阶段/变基模式/ff-only'));
  assert.ok(hasChildStartingWith(tree, '配置/sync阶段', '设定Node.js路径'), 'Node.js 路径应在 sync阶段（Invoke-NodeSync 里查找 node）');
  assert.ok(hasChildStartingWith(tree, '配置/sync阶段', '设定H1111_SESSION'));
  assert.ok(hasChildStartingWith(tree, '配置/sync阶段', '设定GH_TOKEN'));
  assert.ok(all.includes('配置/commit阶段/git身份/GHA'));
  assert.ok(hasChildStartingWith(tree, '配置/commit阶段/git身份', '设定自定义邮箱'));
  assert.ok(hasChildStartingWith(tree, '配置/push阶段', '设定PUSH_TOKEN'));

  assert.deepEqual(childrenOf(tree, '配置/结束阶段/断开指定WiFi'), ['同步后断开指定WiFi', '失败时也断开', '并忘记']);
  assert.deepEqual(childrenOf(tree, '配置/结束阶段/通知/标准模式设置'), ['成功', '已是最新', '预期失败', '失败', '内部错误']);
  assert.deepEqual(childrenOf(tree, '配置/结束阶段/通知/累积模式设置/内部错误处理'), ['总是弹出', '不弹出']);
  assert.deepEqual(childrenOf(tree, '配置/结束阶段/通知/通知语言'), ['中文', 'English']);

  // 失败日志捕获在 round 末尾（Save-ErrorCaptureLog）执行，归结束阶段
  assert.deepEqual(
    childrenOf(tree, '配置/结束阶段/失败日志捕获'),
    ['总开关', '捕获预期失败', '捕获其他失败', '跟随日志保留天数清理'],
  );

  // 杂项只剩托盘侧的日志保留与锁定密码
  const misc = childrenOf(tree, '配置/杂项');
  assert.equal(misc.length, 2, '杂项应只有日志保留天数与锁定密码两项');
  assert.ok(hasChildStartingWith(tree, '配置/杂项', '设定日志保留天数'));
  assert.ok(hasChildStartingWith(tree, '配置/杂项', '设定锁定密码'));

  // 间隔类配置已收进「调度与启动」，不得平铺在配置顶层
  assert.ok(hasChildStartingWith(tree, '配置/调度与启动', '设定间隔'));
  assert.ok(hasChildStartingWith(tree, '配置/调度与启动', '设定预期失败重试'));
  assert.ok(!hasChildStartingWith(tree, '配置', '设定间隔'), '「设定间隔」不应平铺在配置顶层');
});

test('真实菜单树：首次启动不显示上次同步信息', { skip: SKIP }, () => {
  const tree = readMenuTree();
  const info = tree.filter((n) => typeof n === 'string');
  assert.ok(!info.some((t) => t.startsWith('上次')), `未同步时不应出现「上次」行，实际：${info.join(' | ')}`);
  assert.ok(info.some((t) => t.startsWith('自启动后已同步')), '缺少同步次数');
  assert.ok(info.some((t) => t.startsWith('下次在')), '缺少下次时间');
});

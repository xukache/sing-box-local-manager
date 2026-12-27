(() => {
  const key = 'sing-box-manager-language';
  const root = document.documentElement;
  const english = {
    "总览": "Overview",
    "路由": "Routing",
    "节点": "Nodes",
    "订阅": "Subscriptions",
    "日志": "Logs",
    "设置": "Settings",
    "本地代理管理": "Local proxy manager",
    "正在连接管理器": "Connecting…",
    "正在连接": "Connecting",
    "启动代理": "Start proxy",
    "当前节点": "Current node",
    "未启动": "Stopped",
    "代理模式": "Proxy mode",
    "规则": "Rule",
    "全局": "Global",
    "直连": "Direct",
    "系统代理": "System proxy",
    "用量未提供": "Usage unavailable",
    "检测延迟": "Test latency",
    "全部节点": "All nodes",
    "查看运行日志": "View logs",
    "默认兜底策略": "Default route",
    "仅规则走代理": "Direct by default",
    "国内直连其余代理": "Proxy outside China",
    "未命中下方规则的流量全部直连国内网络，仅特殊站点走 VPN。": "Only matching sites use the proxy. All other traffic connects directly.",
    "已应用": "Applied",
    "保存并应用": "Save & apply",
    "测试去向": "Test route",
    "常用服务预设包": "Service presets",
    "本地内置核心域名，离线秒启；可为每个服务单独绑定出口节点组": "Built-in rules work offline. Choose a node group for each service.",
    "自定义规则": "Custom rules",
    "0 条": "0",
    "从上到下匹配，优先于预设服务包": "Checked from top to bottom, before service presets.",
    "添加规则": "Add rule",
    "尚未添加自定义规则。开启上方常用服务预设包，或点击“添加规则”指定需要走 VPN 或直连的站点。": "No custom rules yet. Enable a preset above or add a rule to route traffic through a proxy or connect directly.",
    "返回订阅": "Subscriptions",
    "节点组": "Groups",
    "定时巡检可用性与延迟并自动切换": "Regular health checks can switch nodes automatically.",
    "立即巡检": "Check now",
    "新建节点组": "New group",
    "最近自动切换记录": "Recent automatic switches",
    "节点排序": "Sort nodes",
    "默认排序": "Default order",
    "延迟排序": "By latency",
    "速度排序": "By speed",
    "名称排序": "By name",
    "自动选择": "Auto select",
    "选择": "Select",
    "延迟 / 速度": "Latency / Speed",
    "没有匹配的节点": "No matching nodes",
    "导入订阅": "Import subscription",
    "没有匹配的订阅": "No matching subscriptions",
    "级别": "Level",
    "全部": "All",
    "信息": "Info",
    "警告": "Warning",
    "错误": "Error",
    "调试": "Debug",
    "尚无运行日志": "No logs yet",
    "外观": "Appearance",
    "主题与字体": "Theme & font",
    "登录后后台启动": "Start in the background at sign-in",
    "节点自动切换桌面通知": "Node switch notifications",
    "后台自动切换节点时弹出 Windows 通知": "Show a Windows notification when the manager switches nodes automatically.",
    "测试通知": "Test notification",
    "自动避让已耗尽订阅": "Skip subscriptions with no data left",
    "当某个订阅流量用尽时，巡检自动切到其他可用订阅节点": "Switch to a node from another subscription when a data allowance runs out.",
    "自动过滤机场信息伪节点": "Hide non-proxy entries",
    "自动排除“剩余流量 / 官网 / 到期提醒”等非代理提示项": "Filter out notices about data usage, provider websites and expiration dates.",
    "系统代理直连域名（公司内网与系统层绕过）": "System proxy exceptions",
    "公网分流请前往「路由」页配置；此处仅用于让公司内网或本地地址彻底绕过系统代理": "Bypass the system proxy for intranet and local addresses. Use Routing for public websites.",
    "运行环境": "Runtime details",
    "sing-box 版本": "sing-box version",
    "源配置": "Source config",
    "程序路径": "Executable",
    "HTTP 代理": "HTTP proxy",
    "SOCKS5 代理": "SOCKS5 proxy",
    "管理服务": "Manager URL",
    "进程 PID": "Process ID",
    "恢复原代理": "Restore proxy",
    "管理器": "Manager",
    "退出时停止代理并恢复原设置": "Exiting stops the proxy and restores your previous settings.",
    "退出管理器": "Exit manager",
    "订阅链接": "Subscription URL",
    "本地文件": "Local file",
    "订阅名称": "Subscription name",
    "配置文件": "Configuration file",
    "导入后切换使用": "Use this subscription after import",
    "导入": "Import",
    "重命名订阅": "Rename subscription",
    "名称": "Name",
    "保存": "Save",
    "重新导入订阅": "Reimport subscription",
    "取消": "Cancel",
    "重新导入": "Reimport",
    "删除这条规则？": "Delete this rule?",
    "确认删除": "Delete",
    "匹配类型": "Match type",
    "域名后缀（推荐，如 openai.com 含所有子域名）": "Domain suffix (includes subdomains)",
    "精确域名（仅匹配该域名本身）": "Exact domain",
    "域名关键词（域名包含该词即命中）": "Keyword in domain",
    "IP / CIDR 网段（如 149.154.160.0/20）": "IP range (CIDR)",
    "匹配值": "Match value",
    "出口目标": "Destination",
    "备注（选填）": "Note (optional)",
    "确定": "Confirm",
    "节点组名称": "Group name",
    "切换策略": "Switching strategy",
    "自动优选（定时测延迟选最快）": "Auto select (lowest latency)",
    "固定优先 · 智能故障转移": "Sticky failover",
    "故障转移（按顺序优先，挂了切下一个）": "Failover (in order)",
    "手动选择（固定选用指定节点或子组）": "Manual (node or group)",
    "参与来源订阅（不勾选表示使用全部已启用订阅）": "Source subscriptions (leave blank to use all enabled subscriptions)",
    "包含关键词 / 正则（选填）": "Include keywords or regex (optional)",
    "排除关键词 / 正则（选填）": "Exclude keywords or regex (optional)",
    "每 30 秒检查当前节点与 ChatGPT 连通性，连续失败 3 次才切换。优先同地区，其次组内择优。切换后保护 10 分钟，故障节点隔离 15 分钟，恢复后不自动切回。": "Checks the current node’s connection to ChatGPT every 30 seconds. After 3 consecutive failures, it tries the same region first, then the best node in the group. A switch starts a 10-minute cooldown. Failed nodes are excluded for 15 minutes. Recovery does not trigger a switch back.",
    "巡检间隔（分钟）": "Check interval (min)",
    "防抖容差（ms）": "Tolerance (ms)",
    "超时（ms）": "Timeout (ms)",
    "启用低频真实下载测速（每组前 5 个低延迟节点，消耗约 1.5 MB/节点）": "Periodically test download speed on the 5 lowest-latency nodes per group (about 1.5 MB per node).",
    "间隔（分钟）": "Interval (min)",
    "嵌套引用其他节点组（选填，例如故障转移引用不同订阅的自动组）": "Include other groups (optional). For example, use auto-select groups from different subscriptions for failover.",
    "当前筛选匹配预览": "Matching members",
    "0 个成员": "0 members",
    "保存后会校验并应用到 sing-box": "Saving validates the config and applies it to sing-box.",
    "跟随系统": "System",
    "浅色": "Light",
    "深色": "Dark",
    "字体": "Font",
    "可输入系统内任意字体名称": "Enter any installed font name",
    "读取本机字体": "Find local fonts",
    "跟随主题": "Use theme font",
    "输入字体名后按回车应用。读取本机字体需要浏览器授权。": "Press Enter to apply. Finding local fonts requires browser permission.",
    "主题": "Theme",
    "每套都带浅色与深色": "Light and dark variants included",
    "设置只保存在当前浏览器": "Saved in this browser only",
    "完成": "Done",
    "主导航": "Main navigation",
    "收起错误": "Dismiss error",
    "重启代理": "Restart proxy",
    "复制 HTTP 代理地址": "Copy HTTP proxy address",
    "撤销未保存修改": "Discard unsaved changes",
    "输入域名、网址或 IP 测试分流去向，如 claude.ai、corp.example.com": "Domain, URL or IP",
    "测试分流域名": "Test a domain, URL or IP address",
    "切换使用": "Use subscription",
    "搜索节点名称、订阅或协议": "Search nodes",
    "搜索节点": "Search by node, subscription or protocol",
    "代理组": "Proxy groups",
    "节点列表": "Node list",
    "搜索订阅名称": "Search subscriptions",
    "刷新全部用量": "Refresh usage for all subscriptions",
    "暂停自动滚动": "Pause auto-scroll",
    "清空显示": "Clear view",
    "运行日志": "Runtime logs",
    "关闭": "Close",
    "关闭导入": "Close import dialog",
    "导入方式": "Import method",
    "选填": "Optional",
    "关闭重命名": "Close rename dialog",
    "关闭重新导入": "Close reimport dialog",
    "例如 claude.ai 或 github.com": "e.g. claude.ai or github.com",
    "例如 工作 AI 站点": "e.g. AI tools for work",
    "例如 AI 专用 / 香港低延迟": "e.g. Low latency",
    "例如 新加坡|日本|美国": "e.g. Singapore|Japan|US",
    "例如 香港|0\\.1x|不推荐": "e.g. Hong Kong|0\\.1x",
    "明暗模式": "Color mode",
    "关闭外观": "Close appearance settings",
    "跟随主题字体，或输入任意系统字体": "Use theme font",
    "界面字体": "Interface font",
    "展开字体列表": "Show fonts",
    "可用字体": "Available fonts",
    "主题风格": "Theme styles",
  };

  // Only bind the original markup. API data, editable values and logs are never
  // passed through the label dictionary, even if they happen to match a label.
  const bindings = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const original = node.data;
    const label = original.trim();
    if (Object.hasOwn(english, label)) {
      bindings.push(() => { node.data = original.replace(label, t(label)); });
    }
  }
  for (const element of document.querySelectorAll('[title], [placeholder], [aria-label]')) {
    for (const attr of ['title', 'placeholder', 'aria-label']) {
      const original = element.getAttribute(attr);
      if (Object.hasOwn(english, original)) bindings.push(() => element.setAttribute(attr, t(original)));
    }
  }

  function t(zh, en = english[zh]) {
    return root.lang === 'en' ? en ?? zh : zh;
  }
  function apply(language) {
    root.lang = language;
    for (const update of bindings) update();
    const button = document.getElementById('language-toggle');
    button.lang = t('en', 'zh-CN');
    button.title = t('Switch to English', '切换到中文');
    button.querySelector('span').textContent = t('English', '中文');
  }
  function toggle() {
    apply(t('en', 'zh-CN'));
    try { localStorage.setItem(key, root.lang); } catch { /* Session only. */ }
  }
  function groupName(group) {
    if (group.id === 'default-proxy' && group.name === '默认代理') return t(group.name, 'Default proxy');
    if (group.id === 'ai-group' && group.name === 'AI 专用') return t(group.name, 'AI only');
    return group.name;
  }
  function subscriptionName(name, id) {
    return id === 'local-original' && name === '默认配置' ? t(name, 'Default profile') : name;
  }

  let saved;
  try { saved = localStorage.getItem(key); } catch { /* Use the browser language. */ }
  apply(['en', 'zh-CN'].includes(saved) ? saved : /^zh\b/i.test(navigator.language) ? 'zh-CN' : 'en');
  window.managerI18n = { t, toggle, groupName, subscriptionName };
})();

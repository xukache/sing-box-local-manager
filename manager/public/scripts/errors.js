(() => {
  // The API sends redacted diagnostic text. Match known messages only, keeping
  // technical details and unknown messages intact for troubleshooting.
  const messages = {
    '已恢复上次运行遗留的系统代理设置。': 'Restored system proxy settings from the previous session.',
    '系统代理已被其他软件修改，保留当前设置。': 'Another app changed the system proxy. Kept the current settings.',
    '系统代理已被外部修改，未覆盖当前设置。': 'The system proxy changed externally. Kept the current settings.',
    '检测到中断的订阅切换，已按持久化选用记录恢复配置；代理等待启动。': 'A subscription switch was interrupted. Restored the saved selection. The proxy is waiting to start.',
    '已复用公共规则集缓存，跳过启动期远程下载。': 'Using cached rule sets. Skipped downloading rules at startup.',
    '正在检查配置并启动 sing-box。': 'Checking the configuration and starting sing-box.',
    'sing-box 已就绪。': 'sing-box is ready.',
    '已确认本地代理端口就绪，沿用原系统代理设置。': 'Local proxy ports are ready. Kept the system proxy settings.',
    '内核重启中，暂时保留系统代理，15 秒超时保护已启动。': 'Restarting sing-box. Keeping the system proxy active for up to 15 seconds.',
    '代理已停止，系统代理恢复操作已完成。': 'Proxy stopped. System proxy recovery complete.',
    '订阅切换已确认。': 'Subscription switch confirmed.',
    '路由与节点组策略已保存。': 'Routing and group settings saved.',
    '路由与节点组策略已保存并应用生效。': 'Routing and group settings saved and applied.',

    '请求内容过大。': 'The request is too large.',
    '无效的 JSON 请求。': 'Invalid JSON request.',
    '请求来源不允许。': 'This request origin is not allowed.',
    '页面不存在。': 'Page not found.',
    '日志位置无效。': 'Invalid log position.',
    '请求方法不允许。': 'Request method not allowed.',
    '导入后切换选项无效。': 'Invalid setting for switching after import.',
    '接口不存在。': 'API endpoint not found.',
    '会话已失效，请刷新管理页。': 'Your session has expired. Reload the manager.',
    '管理器正在退出。': 'The manager is shutting down.',
    '订阅操作正在进行，请完成后退出。': 'Wait for the subscription operation to finish before exiting.',
    '开关值无效。': 'Invalid switch value.',
    '命令执行超时。': 'The command timed out.',
    '命令输出超过限制。': 'Command output exceeded the size limit.',

    // Proxy, startup and browser bypass
    '上一次代理进程尚未退出，请先停止代理。': 'The previous proxy process is still running. Stop the proxy first.',
    'sing-box 意外退出（未知原因）。': 'sing-box exited unexpectedly (unknown cause).',
    '没有可用的本地端口用于订阅下载。': 'No local port is available for subscription downloads.',
    'sing-box 在启动期间退出，请查看日志。': 'sing-box exited during startup. Check the logs.',
    '启动超过 90 秒仍未就绪，请查看日志中的规则下载或端口错误。': 'Startup timed out after 90 seconds. Check the logs for rule download or port errors.',
    '代理组恢复后未能读回确认。': 'Could not verify the restored group selection.',
    '内核在就绪确认前退出。': 'sing-box exited before startup completed.',
    '内核在系统代理确认时退出。': 'sing-box exited while checking the system proxy.',
    '进程未能退出，请查看系统中的进程状态。': 'Could not stop the process. Check its status in Task Manager.',
    '系统代理控制仅支持 Windows。': 'System proxy controls require Windows.',
    '登录自启仅支持 Windows。': 'Launch at sign-in requires Windows.',
    '当前环境无法发送桌面通知。': 'Desktop notifications are unavailable on this system.',
    '代理交接已过期，未重新接管系统代理。': 'The handoff expired. The manager did not reclaim the system proxy.',
    '交接期间系统代理已变化，保留外部设置。': 'Another app changed the system proxy during handoff. Those settings were kept.',
    '当前系统代理不属于本管理器，已保留现有连接。请先确认系统代理设置。': 'Another app controls the system proxy. The existing connection was kept. Check your system proxy settings.',
    '重启超过 15 秒，已触发系统代理恢复保护。': 'Restart timed out after 15 seconds. System proxy recovery has started.',
    '重启交接已过期，系统代理恢复保护已触发。': 'The restart handoff expired. System proxy recovery has started.',
    '代理恢复看护进程未能启动。': 'Could not start the proxy recovery process.',
    '代理交接标识无效。': 'Invalid proxy handoff ID.',
    '代理恢复进程标识无效。': 'Invalid proxy recovery process ID.',
    '系统代理恢复尚未完成，请检查恢复记录。': 'System proxy recovery is incomplete. Check the recovery journal.',
    '无效的代理模式。': 'Invalid proxy mode.',
    '模式修改后未能读回确认。': 'Could not verify the new proxy mode.',
    '直连域名须为数组，最多 200 项。': 'Enter up to 200 bypass domains.',
    'browser-bypass.json 需要包含 domains 数组。': 'browser-bypass.json must include a domains array.',
    '浏览器跳过列表中的域名必须是字符串。': 'Each bypass domain must be a string.',
    '浏览器跳过列表包含无效域名，请只填写域名或 *.example.com，不含 https://、端口或路径。': 'Invalid bypass domain. Enter a domain or *.example.com without a protocol, port or path.',

    // Subscription operations and downloads
    '正在切换订阅，请等待操作完成。': 'Wait for the subscription switch to finish.',
    '正在导入订阅，请稍后切换。': 'Wait for the import to finish before switching subscriptions.',
    '该订阅当前正参与节点池，请先关闭参与开关后再删除。': 'Remove this subscription from the node pool before deleting it.',
    '至少需要保留一个启用订阅参与节点池。': 'Keep at least one subscription enabled in the node pool.',
    '目标订阅节点未能读回确认。': 'Could not verify the node selected for the new subscription.',
    '订阅名称须为 1–100 个字符。': 'Subscription names must be 1–100 characters long.',
    '已有订阅正在导入。': 'A subscription import is already in progress.',
    '已有订阅正在导入或更新。': 'A subscription import or update is already in progress.',
    '请选择订阅链接或本地文件。': 'Choose a subscription URL or a local file.',
    '该订阅已导入，可在订阅卡片的菜单中选择“重新导入”获取最新节点。': 'This subscription already exists. Choose “Reimport” from its card menu to get the latest nodes.',
    '本地配置没有可更新的订阅地址，请通过“导入订阅”添加新配置。': 'Local files have no subscription URL. Use “Import” to add a new configuration.',
    '订阅已改变，请重试更新。': 'The subscription changed. Try updating it again.',
    '订阅记录已改变，请刷新后重试。': 'Subscription records changed. Refresh and try again.',
    '订阅存储版本或结构无效，请保留文件后检查。': 'Invalid subscription store version or format. Keep a copy of the file before inspecting it.',
    '订阅存储记录无效。': 'Invalid subscription record.',
    '订阅代理组选择记录无效。': 'Invalid saved subscription group selection.',
    '已选订阅不存在，不能自动切换其他订阅。': 'The selected subscription is missing. The manager cannot switch automatically.',
    '订阅 ID 无效。': 'Invalid subscription ID.',
    '订阅配置引用无效。': 'Invalid subscription configuration reference.',
    '订阅不存在。': 'Subscription not found.',
    '订阅已被其他操作修改，未自动恢复。': 'Another operation changed this subscription. Automatic recovery was skipped.',
    '本地配置没有可刷新的用量接口。': 'Local files cannot provide usage updates.',
    '订阅服务返回的用量数据无效。': 'The provider returned invalid usage data.',
    '订阅已改变，忽略本次刷新结果。': 'The subscription changed. The refresh result was discarded.',
    '当前选用订阅不可删除，请先切换。': 'Switch to another subscription before deleting this one.',
    '撤销已过期。': 'The time to undo this action has expired.',
    '该订阅已重新导入。': 'This subscription has already been reimported.',
    '请输入完整的 HTTP/HTTPS 订阅地址。': 'Enter a complete HTTP or HTTPS subscription URL.',
    '订阅地址协议或格式不受支持。': 'Unsupported subscription URL scheme or format.',
    '订阅地址必须使用公开网络域名。': 'Use a public domain for the subscription URL.',
    '订阅地址不能指向本机或内网地址。': 'The subscription URL cannot point to a local or private address.',
    '订阅地址在本机解析到非公开网络，请先启动代理后再导入，或检查 DNS。': 'The subscription URL resolves to a private address. Start the proxy before importing or check your DNS settings.',
    '订阅重定向次数过多或地址无效。': 'Too many redirects or an invalid subscription URL.',
    '订阅内容超过大小限制。': 'The subscription exceeds the size limit.',
    '订阅服务没有返回内容。': 'The subscription provider returned no data.',
    '订阅请求超时，请稍后重试。': 'The subscription request timed out. Try again later.',
    '订阅获取失败，请检查网络和地址。': 'Download failed. Check your network and subscription URL.',

    // Subscription validation
    '订阅没有有效节点，或节点数超过限制。': 'The subscription has no valid nodes or exceeds the node limit.',
    '节点名称无效或重复。': 'Node names must be valid and unique.',
    '订阅没有可用代理节点。': 'The subscription has no usable proxy nodes.',
    '订阅分组成员必须是列表。': 'Subscription group members must be a list.',
    '订阅分组或 detour 引用了不存在的节点。': 'A subscription group or detour references a missing node.',
    '分组默认节点不在成员中。': 'The default node must belong to the group.',
    '订阅的出站依赖存在循环。': 'The subscription has a circular outbound dependency.',
    '订阅的出站依赖层级过深。': 'Outbound dependencies are nested too deeply.',
    '订阅内容为空或超过 5 MiB。': 'The subscription is empty or exceeds 5 MiB.',
    '订阅不是有效的 JSON/YAML。': 'The subscription contains invalid JSON or YAML.',
    '不支持该订阅格式，请使用 sing-box JSON 或 Clash YAML。': 'Unsupported subscription format. Use sing-box JSON or Clash YAML.',
    '不支持该订阅格式，或订阅没有可用节点。': 'Unsupported format or no usable subscription nodes.',
    '订阅清洗后没有可用节点。': 'No usable nodes remain after filtering.',
    '公共配置缺少直连出站。': 'The shared configuration needs a direct outbound.',
    '订阅分组包含已弃用的拒绝出站，无法完整转换。': 'A deprecated block outbound prevents full group conversion.',
    '公共 DNS/路由引用了旧订阅的专属节点，无法安全合成。': 'Shared DNS or routing rules reference nodes unique to the previous subscription. The configurations cannot be merged safely.',
    '公共路由包含无条件终止规则，无法保真合并 Clash rules。': 'An unconditional final rule in the shared configuration conflicts with the Clash rules.',
    'config.json 无法读取，或不是有效的 JSON。': 'Could not read config.json or parse it as JSON.',
    '配置必须包含有效的 inbounds 和 outbounds。': 'The configuration needs valid inbounds and outbounds.',
    '普通用户管理器不支持 TUN，请先移除 TUN 入站。': 'Remove TUN inbounds to use this manager without administrator privileges.',
    '本地代理入站必须使用 127.0.0.1 和有效端口。': 'Local proxy inbounds must use 127.0.0.1 and a valid port.',
    '配置需要 mixed 或 http 入站，用于系统代理。': 'The system proxy requires a mixed or HTTP inbound.',
    'Clash API 必须监听 127.0.0.1 的有效端口。': 'The Clash API must listen on 127.0.0.1 at a valid port.',
    '配置中没有可供选择节点的 selector 组。': 'The configuration needs a selector group for node selection.',

    // Routing, groups and tests
    '文本内容包含非法字符或超出长度限制。': 'Text contains invalid characters or exceeds the length limit.',
    '测速地址格式无效。': 'Invalid test URL.',
    '测速地址仅支持不含账号密码的 http/https 链接。': 'Use an HTTP or HTTPS test URL without a username or password.',
    '路由与节点组策略必须是对象。': 'The routing and group policy must be an object.',
    '自定义节点组数量不能超过 40 个。': 'You can create up to 40 custom groups.',
    '节点组之间存在循环嵌套引用，请检查子组配置。': 'Groups cannot reference each other in a cycle. Check the subgroups.',
    '自定义规则数量不能超过 500 条。': 'You can create up to 500 custom rules.',
    '请输入要测试的域名、网址或 IP。': 'Enter a domain, URL or IP address to test.',
    '无法解析输入的网址。': 'Could not parse the URL.',
    '请输入有效的域名或 IP。': 'Enter a valid domain or IP address.',
    '该节点不属于当前选择组。': 'This node does not belong to the selected group.',
    '该节点不属于当前节点组。': 'This node does not belong to this group.',
    '节点修改后未能读回确认。': 'Could not verify the new node selection.',
    '请先启动代理再检测延迟。': 'Start the proxy before testing latency.',
    '已有延迟检测正在进行。': 'A latency test is already running.',
    '未知节点。': 'Unknown node.',
    '当前未启用自定义节点组策略。': 'Custom groups are disabled.',
    '节点组不存在。': 'Group not found.',
    '请先启动代理再执行节点组巡检。': 'Start the proxy before checking groups.',
    '请先启动代理再执行真实下载测速。': 'Start the proxy before testing download speed.',
    '已有真实下载测速正在进行。': 'A download speed test is already running.',
    '已有真实下载测速正在进行，请稍候。': 'Wait for the current download speed test to finish.',
    '代理未运行或测速通道未就绪。': 'The proxy is stopped or the speed test is not ready.',
    '请指定要测速的节点或节点组。': 'Choose a node or group to test.',
    '没有可测速的节点。': 'No nodes are available to test.',
    '测速超时': 'Speed test timed out',
    '下载数据不足，无法计算速率': 'Too little data to calculate download speed',
    '测速已中止': 'Speed test canceled',
    '下载测速超时': 'Download speed test timed out',
    '网络错误': 'Network error',
    '超时或不可达': 'Timed out or unreachable',
    '检测超时或失败': 'Test timed out or failed',
    '检测失败': 'Test failed',
    '该节点组当前无匹配节点': 'No nodes match this group',
    '出口读回失败': 'Could not verify the outbound',
    '组内所有候选节点均超时或不可达': 'All nodes in this group timed out or were unreachable',
    '无法确认当前出口，保留原选择': 'Could not verify the outbound. Kept the current selection.',
    '没有通过双重验证的备用出口，保留原节点，请检查本机网络和 AI 服务': 'No backup passed both checks. Kept the current node. Check your network and AI service.',

    // Group switch history
    '原订阅额度已耗尽，故障转移至可用订阅': 'Quota reached. Switched to an available subscription.',
    '原节点不可达，故障转移至下一优先级节点': 'Node unreachable. Switched to the next node in priority order.',
    '按故障转移优先级切换至更高优先可用节点': 'Switched to an available node with higher priority.',
    '初始化选择延迟最低节点': 'Selected the lowest-latency node at startup.',
    '原订阅额度已耗尽，自动切至其他可用订阅': 'Quota reached. Switched to another subscription.',
    '当前节点不可达，自动切换至最快可用节点': 'Node unreachable. Switched to the fastest available node.',
    '当前订阅已耗尽': 'Quota reached',
    '同地区优先': 'Preferred the same region',
    '跨地区择优': 'Chose the best node in another region',
    '高延迟节点保底': 'Fell back to a higher-latency node',
  };

  // A failed operation may wrap a second error, e.g. a failed rollback
  // followed by a configuration check or a port conflict.
  const prefixes = {
    '策略保存失败': 'Could not save the policy',
    '策略应用失败，已恢复原配置': 'Could not apply the policy. Restored the previous configuration',
    '策略应用失败且原配置未能恢复': 'Could not apply the policy or restore the previous configuration',
    '订阅更新失败，已恢复原订阅': 'Update failed. Restored the previous subscription',
    '订阅更新失败且原订阅未能恢复': 'Could not update or restore the previous subscription',
    '切换失败，已恢复原订阅': 'Switch failed. Restored the previous subscription',
    '切换失败且原订阅未能恢复': 'Could not switch or restore the previous subscription',
    '切换失败': 'Switch failed',
    '配置检查失败': 'Configuration check failed',
    '登录自启操作失败': 'Could not change the launch at sign-in setting',
    'Windows 系统代理操作失败': 'Windows system proxy operation failed',
    '直连规则未能应用': 'Could not apply the bypass rules',
    '下载测速失败': 'Download speed test failed',
  };

  const patterns = [
    [/^命令执行失败（(.+)）。$/, 'Command failed ($1).'],
    [/^Clash API 请求失败（HTTP (\d+)）。$/, 'Clash API request failed (HTTP $1).'],
    [/^端口 (\d+) 已被占用，请先退出命令行中运行的 sing-box 或其他占用程序。$/, 'Port $1 is in use. Close the other sing-box instance or app using it.'],
    [/^sing-box 意外退出（(.+)）。$/, 'sing-box exited unexpectedly ($1).'],
    [/^Windows 注册表值 (.+) 格式无效。$/, 'Invalid Windows registry value for $1.'],
    [/^订阅域名无法解析（(.+)），请检查 DNS 后重试。$/, 'Could not resolve the subscription domain ($1). Check DNS and try again.'],
    [/^订阅服务返回 HTTP (\d+)。$/, 'The subscription provider returned HTTP $1.'],
    [/^订阅获取失败（(.+)），请检查网络和地址。$/, 'Download failed ($1). Check your network and subscription URL.'],
    [/^Clash 不支持或无法保真转换的选项：(.+)$/, 'Unsupported Clash option or incompatible setting: $1'],
    [/^订阅含暂不支持的协议：(.+)$/, 'Unsupported protocol at $1'],
    [/^节点组第 (\d+) 项无效。$/, 'Group $1 is invalid.'],
    [/^节点组 ID 无效或重复：(.+)$/, 'Invalid or duplicate group ID: $1'],
    [/^节点组 (.+) 缺少名称。$/, 'Enter a name for group $1.'],
    [/^节点组名称重复：(.+)$/, 'Group name already in use: $1'],
    [/^节点组「(.+)」的包含筛选正则无效。$/, 'Invalid inclusion pattern for “$1”.'],
    [/^节点组「(.+)」的排除筛选正则无效。$/, 'Invalid exclusion pattern for “$1”.'],
    [/^节点组「(.+)」引用了不存在的子组：(.+)$/, 'Group “$1” references a missing subgroup: $2'],
    [/^自定义规则第 (\d+) 项无效。$/, 'Rule $1 is invalid.'],
    [/^自定义规则第 (\d+) 项的匹配类型无效：(.*)$/, 'Rule $1 has an invalid match type: $2'],
    [/^自定义规则第 (\d+) 项缺少匹配值。$/, 'Enter a match value for rule $1.'],
    [/^自定义规则第 (\d+) 项域名无效：(.+)$/, 'Rule $1 has an invalid domain: $2'],
    [/^自定义规则第 (\d+) 项关键词不能包含空格或逗号：(.+)$/, 'Rule $1 keywords cannot contain spaces or commas: $2'],
    [/^自定义规则第 (\d+) 项 IP\/CIDR 无效：(.+)$/, 'Rule $1 has an invalid IP address or CIDR range: $2'],
    [/^测速端点返回 HTTP (\d+)$/, 'Speed test server returned HTTP $1'],
    [/^当前出口连续 (\d+) 次探测失败$/, '$1 consecutive checks failed'],
    [/^原订阅额度已耗尽，优先切至同地区\((\w+)\)可用订阅（(\d+)ms）$/, 'Quota reached. Switched to another subscription in $1 ($2 ms).'],
    [/^原订阅额度已耗尽且同地区\((\w+)\)无 ≤(\d+)ms 可用节点，切至其他地区$/, 'Quota reached. No node in $1 within $2 ms. Switched regions.'],
    [/^当前节点不可达，优先切至同地区\((\w+)\)可用节点（(\d+)ms）$/, 'Node unreachable. Switched to another node in $1 ($2 ms).'],
    [/^当前节点不可达且同地区\((\w+)\)延迟均高于 (\d+)ms，切至其他地区最快节点（(\d+)ms）$/, 'No reachable node in $1 within $2 ms. Switched to the fastest node elsewhere ($3 ms).'],
    [/^当前节点不可达且同地区\((\w+)\)无可用节点，切至其他地区最快节点（(\d+)ms）$/, 'No reachable node in $1. Switched to the fastest node elsewhere ($2 ms).'],
    [/^发现同地区\((\w+)\)更低延迟节点（(\d+)ms → (\d+)ms）$/, 'Lower latency in $1 ($2 ms → $3 ms).'],
    [/^当前节点延迟过高（(\d+)ms > (\d+)ms），优先切至同地区\((\w+)\)节点（(\d+)ms）$/, 'High latency ($1 ms > $2 ms). Switched to another node in $3 ($4 ms).'],
    [/^当前节点及同地区\((\w+)\)延迟均高于 (\d+)ms，切至其他地区最快节点（(\d+)ms → (\d+)ms）$/, 'Latency in $1 exceeded $2 ms. Switched regions ($3 ms → $4 ms).'],
    [/^发现更低延迟节点（(\d+)ms → (\d+)ms）$/, 'Lower latency ($1 ms → $2 ms).'],
    [/^真实下载测速切换（(?:同地区\((\w+)\)优先 · )?([\d.]+ MB\/s)，原节点(失败|[\d.]+ MB\/s)）$/,
      (_, region, rate, previous) => 'Download test' + (region ? ' in ' + region : '') + ': ' + rate +
        (previous === '失败' ? ' (previous test failed)' : ' (previous node: ' + previous + ')')],
  ];

  function translate(message) {
    if (Object.hasOwn(messages, message)) return messages[message];
    const prefix = message.split('：', 1)[0];
    if (Object.hasOwn(prefixes, prefix) && message.length > prefix.length) {
      return prefixes[prefix] + ': ' + translate(message.slice(prefix.length + 1));
    }
    const proxy = message.match(/^系统代理未能自动设置，本地代理服务仍可使用（HTTP 127\.0\.0\.1:(\d+)）。/);
    if (proxy) {
      return 'Could not set the system proxy. The local HTTP proxy is still available at 127.0.0.1:' +
        proxy[1] + '. ' + translate(message.slice(proxy[0].length));
    }
    const sticky = message.match(/^(当前订阅已耗尽|当前出口连续 \d+ 次探测失败)，(同地区优先|跨地区择优|高延迟节点保底)$/);
    if (sticky) return translate(sticky[1]) + '. ' + messages[sticky[2]] + '.';
    for (const [pattern, replacement] of patterns) {
      if (pattern.test(message)) return message.replace(pattern, replacement);
    }
    return message;
  }

  // Restrict log translation to exact manager messages. Keep kernel output intact.
  window.managerI18n.log = message => Object.hasOwn(messages, message)
    ? window.managerI18n.t(message, messages[message]) : message;
  window.managerI18n.error = message => {
    if (document.documentElement.lang !== 'en' || !message || typeof message !== 'string') return message;
    if (!message.includes('；')) return translate(message);
    const parts = message.split('；');
    const translated = parts.map(translate);
    return translated.some((part, index) => part !== parts[index]) ? translated.join(' · ') : message;
  };
})();

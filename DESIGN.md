# 飞羽（sing-box 本地管理器）设计规范

更新：2026-12-25

## 方向

经典侧栏工作台：左侧固定导航，右侧单列内容，操作靠近对象，状态用文字与颜色双重表达。所有页面共用一套语义变量，皮肤与明暗只换取值，不换结构。（用户确认：采用经典侧栏方案）

## 品牌资产（不动）

- **飞羽**品牌名（底层内核 `sing-box`）与翡翠森绿极简几何雨燕圆角图标（`manager/public/assets/logo.png`、`favicon-32.png`、`favicon.ico`，分别由 `/logo.png`、`/favicon-32.png`、`/favicon.ico` 静态白名单提供）；图标自带透明圆角形态，在全部 9 套皮肤与深浅模式下保持完整比例、不叠加边框或裁剪。（用户确认：2026-12-25 替换原地球标志并更名为「飞羽」）
- 经典皮肤沿用原版绿色体系，作为默认外观。（用户确认）

## 语义角色

变量定义在 `manager/public/styles/style.css`；这里只写用途，不抄取值。

- `--bg`、`--surface`、`--sidebar`、`--soft`、`--fill`：页面底、卡片面、侧栏、内凹面（日志/输入）、弱填充（徽标/分段底）。同一层不重复叠加底色。
- `--hover`、`--green-soft`、`--green-tint`、`--green-mid`：悬停、选中行、选中卡片、导航当前项。选中状态始终配合文字或图标，不只用底色。
- `--text`、`--muted`、`--text-soft`、`--nav-text`、`--icon`：正文、次要说明、表格标识、导航、图标。正文与次要文字在浅深两色下都需达到 4.5:1。
- `--line`、`--line-soft`、`--line-strong`、`--control-line`：分组分隔、列表行分隔、强调边界、输入与单选边界。分隔线只承担结构，不承担状态。
- `--green`、`--green-strong`、`--green-hover`、`--on-green`：主操作、当前项文字、主按钮悬停与按钮前景。主操作色不用于大面积装饰。
- `--ok`、`--red`、`--orange`、`--amber`、`--amber-bg`、`--err-bg`、`--err-line`、`--err-text`：成功、错误、失败延迟、警告与对应底色。颜色必须与文字标签同时出现。
- `--font-ui`、`--font-heading`、`--font-mono`：界面、标题、日志与数字。默认界面字体为内置开源 `LXGW WenKai`（优先匹配本机安装版，否则自动加载随仓库打包的离线 `/assets/fonts/LXGWWenKaiLite-Regular.woff2`，SIL OFL 1.1），用户自定义字体时同时覆盖界面与标题，等宽字体不动。
- 形状：`--radius`、`--radius-sm`、`--radius-lg` 与控件派生值 `--control-radius`、`--control-radius-sm`；导航、按钮、分段控件不用胶囊形，`--radius-pill` 只用于开关轨道。
- 空间：`--nav-w`、`--content-max`、`--page-pad-x`、`--page-pad-y`、`--row-min`。内容列居中并保留两侧留白，不把主区拉满。
- 阴影：`--shadow-dialog`、`--shadow-menu`、`--shadow-toast`、`--shadow-indicator`；仅用于浮层、菜单、提示与分段滑块。
- 动效：全站沿用 `cubic-bezier(0.22, 1, 0.36, 1)` 指数减速曲线、原生 View Transitions 径向光幕切换（亮暗与皮肤切换）及 9 套皮肤各自贴合材质的克制微动效（宣纸印章落墨、极夜冰面滑行、纸草 130ms 精密刻度、夜行蓝紫冷电斜掠、奶油轻弹浮卡、玫瑰灰 280ms 下划线描边、陶土柔泥浮卡、经典 160ms 原生干脆、暖窗新岁暖阳斜掠）。系统启用减少动态效果时剥离位移/缩放/旋转/呼吸动画，保留 140–160ms 原位透明度与色彩过渡。

## 主题与皮肤

- 9 套皮肤：`classic`（默认）、`newyear`（暖窗新岁 · 陶土无边框毛玻璃 + 同窗昼夜治愈壁纸 `/assets/cozy-ny-{light,dark}-1536.webp`）、`paper`、`nord`、`solar`、`tokyo`、`catppuccin`、`rose`、`clay`；每套都定义浅色与深色两版 token。（用户确认：2026-12-25 新增「暖窗新岁」元旦治愈皮肤，采用陶土圆角毛玻璃卡片、同窗昼夜插画壁纸与克制微动效）
- 明暗偏好为 `system`（默认，跟随系统）、`light`、`dark`；皮肤与字体也保存在浏览器本地，不写入服务端配置。（用户确认：需要亮暗切换；默认跟随系统与侧栏快捷切换为采用方案）
- 主题在页面渲染前由 `manager/public/scripts/theme.js` 同步应用，避免首屏闪烁；服务端 CSP 禁止内联脚本，新增脚本必须作为独立文件注册到静态白名单。（Agent 推断）

## 可用组件

- `manager/public/scripts/icons.js`：本地 Lucide 图标子集，使用 `data-icon` 声明，经 `renderIcons()` 渲染；不引入 CDN 或 Emoji 当图标。
- `manager/public/styles/style.css`：语义变量与全部基础组件。按钮 `primary-button`、`secondary-button`、`danger-button`、`icon-button`、`quiet-button`；分段控件 `segments`（选中项用 `aria-pressed`）；开关 `switch`。
- `manager/public/index.html`：页面骨架与对话框。对话框统一使用 `dialog`、`dialog-heading`、`dialog-copy`、`dialog-footer`、`dialog-error`；标题 18px，说明用次要文字色。
- `manager/public/scripts/subscriptions.js`：订阅卡片（`subscription-card`）、状态徽标 `subscription-badge`、操作菜单 `subscription-menu`、导入/重命名/重新导入对话框。
- `manager/public/scripts/routing.js`、`manager/public/scripts/groups.js`：规则路由页、域名命中测试、自定义节点组卡片与编辑弹窗。
- `manager/public/scripts/app.js`：外观入口、明暗与皮肤渲染、总览与节点交互。新页面先复用这些类，不另画一套控件。

## 操作反馈与删除确认

- 「路由」页区分草稿和已生效的规则。测试去向读取草稿。保存期间禁用重复提交，成功后按代理状态显示「已应用生效」或「已保存 · 启动后生效」。
- 删除自定义规则时，使用 `#delete-rule-dialog` 展示规则值、匹配类型和目标。取消时保留原规则。确认只修改草稿，提示用户点「保存并应用」后才生效。如规则在弹窗打开期间已变化，禁止按旧内容确认删除。
- 需要用户决定的操作用确认窗。已完成的操作用短时提示、状态文字或按钮变化反馈。遵循减少动态效果的系统偏好，确保关闭动效后仍能读到操作结果。

## 订阅管理规则

- 卡片右上刷新图标只刷新用量，不替换节点；需要新节点时使用菜单里的“重新导入”。（用户确认）
- “重新导入”必须先弹出确认框，文案说明会重新下载并替换节点，并根据当前状态说明影响：使用中会重启 sing-box 并短暂中断连接；已选用但未运行需启动后生效；未使用则不会重启代理。（用户确认）
- 重新导入会清洗并检查新配置，按修订号原子替换快照；保留仍存在的节点选择，旧选择失效时回落到新配置默认值；正在使用时重启失败必须恢复旧快照并重新启动。（用户确认）
- 同一订阅地址的重复导入仍被拦截，错误提示必须指向卡片菜单的“重新导入”，不能引导用户改链接或删除后重建。（用户确认）
- 本地文件订阅没有可下载地址，不提供重新导入。
- 卡片状态使用文字徽标：使用中、已选用、更新中、切换中；更新期间相关操作不可用，完成或失败通过提示条告知。

## 用户取舍

- 2026-11-09：采用深色模式，默认跟随系统，并保留侧栏一键切换。（用户确认）
- 2026-11-18：重新导入增加二次确认，确认文案必须说明是否重启代理。（用户确认）
- 2026-11-18：订阅刷新与重新导入职责分开，刷新只更新用量。（用户确认）
- 2026-11-18：把以上规则与外观变量写入本文件，后续页面按此执行。（用户确认）
- 皮肤与字体系统按现有实现整理，未在本轮重新逐套确认。（Agent 推断）

## 不要做

- 不在组件里硬编码颜色、圆角或阴影，必须使用 `manager/public/styles/style.css` 的语义变量。
- 不为单个页面另建主题系统或第二套按钮/对话框样式。
- 不把导航、按钮或分段控件做成胶囊形；不混用不同圆角档位。
- 不在没有确认的情况下触发重新导入；不用刷新按钮悄悄替换节点配置。
- 不在界面、日志或错误提示中输出订阅链接、节点密码、UUID 或 Reality 密钥。
- 不用整页刷新实现主题切换。

## 样板页面

- `manager/public/index.html`：全部视图、对话框与外观设置的唯一结构样板，取值与组件以它和 `manager/public/styles/style.css` 的代码为准。

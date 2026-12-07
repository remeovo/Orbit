# BeUI 组件

工作台从 [BeUI AI Sidebar registry](https://beui.dev/r/ai-sidebar) 引入 AI Sidebar、Animated Sidebar 及其内部依赖，采用 [MIT 许可](LICENSE)。

Orbit 将 registry 路径转换为相对导入，给资源树增加只读模式，并适配 React 18 的 `inert` 属性。应用装配和主题分别在上级 `layout/` 与 `styles/workspace-layout.css` 中。

`/studio` 还使用 BeUI 的 Button、Input、Tabs、Select、Checkbox、Switch、Collapsible、Alert、Center Morph Modal、Drawer、Morph Popover，以及 Message、Message Bubble、Message Scroller、Prompt Input 和 Agent Activity。跨领域的控件接入在 `components/controls/`，组件与业务状态之间继续使用 Orbit 的回调。

主页用 Chat App 装配外壳，沿用 AI Sidebar 示例的侧栏布局与官方浅色、深色配色，并使用 Message Group、Message Avatar、Thinking Shimmer 和 Streaming Response。Agent 列表使用 Table 和交互式 Card，技能和工作流目录使用 Card。技能状态使用 Animated Badge，JSON 技能包选择使用 Attachment Upload，代码与试跑结果使用 Copy Button。AI 搭建助手复用 Message Scroller、Message Bubble、Prompt Input 和 Loader。首页、设计预览与组织工作台共用对应的表单控件。

Registry 源码只导入实际使用的组件及传递依赖。React 18 兼容改动集中在 DOM ref、`inert` 和浮层宿主，主题映射由 `styles/index.css` 提供。

import type { LocaleMessages } from "../../../components/beui/lib/i18n";

export const workspaceShellMessages = {
  chat: "对话",
  newAgent: "新建 Agent",
  searchAgents: "搜索 Agent…",
  searchSkills: "搜索技能…",
  searchWorkflows: "搜索工作流…",
  settings: "设置",
  toggleSidebar: "切换侧栏",
  closeSidebar: "关闭侧栏",
  loadAssistant: "正在加载主助手…",
  loadChat: "正在加载对话…"
};

export const workspaceSettingsMessages = {
  profile: "个人资料",
  preferences: "偏好",
  models: "模型配置",
  system: "系统",
  profileTitle: "你的身份",
  preferencesTitle: "界面与交互",
  modelsTitle: "管理模型配置",
  systemTitle: "运行与连接",
  profileDescription: "用于会话默认署名与本地档案，全部存储于本机。",
  preferencesDescription: "主题、语言与动效设置。",
  modelsDescription: "配置模型与 API Key，供多个 Agent 复用。",
  systemDescription: "查看运行连接和测试会话状态。",
  sections: "设置分类",
  unnamed: "未命名",
  done: "完成",
  edit: "编辑资料",
  nickname: "昵称",
  description: "简介",
  save: "保存更改",
  cancel: "取消",
  theme: "主题",
  colors: "深色 / 浅色",
  dark: "深色",
  light: "浅色",
  language: "界面语言",
  languageScope: "应用于导航、设置与主对话常用控件。",
  motion: "减少动效",
  motionDescription: "关闭时跟随设备的动效偏好",
  runtimeHealth: "运行时健康检查",
  healthy: "正常",
  unhealthy: "异常",
  bff: "BFF 连接",
  sse: "SSE 连接",
  sessionCount: "历史会话",
  storage: "存储位置",
  approvals: "协议化审批",
  enabled: "启用",
  connecting: "SSE 连接中",
  connected: "SSE 已连接",
  disconnected: "SSE 未连接"
};

export const workspaceNavigationMessages = {
  home: "主页",
  workspace: "Orbit 工作台",
  navigation: "工作台导航",
  appearance: "外观与设置",
  light: "切换浅色主题",
  dark: "切换深色主题",
  settings: "设置",
  newChat: "新聊天",
  moreChats: "更多对话",
  resize: "调整侧栏宽度"
};

export const workspaceTreeMessages = {
  confirmDelete: "删除「{name}」及其聊天记录？",
  retry: "重试",
  loading: "正在读取工作区…",
  label: "工作区和最近对话",
  workspaces: "工作区",
  newWorkspace: "新建工作区",
  workspaceName: "工作区名称",
  create: "创建",
  newChat: "在 {name} 新聊天",
  workspaceChats: "{name}的对话",
  recent: "最近",
  recentChats: "最近对话",
  empty: "还没有未归属的对话"
};

export const workspaceConversationMessages = {
  actions: "对话操作 {name}",
  unpin: "取消置顶",
  pin: "置顶",
  move: "移动位置",
  unassigned: "无工作区（最近）",
  delete: "删除"
};

export const workspaceSelectorMessages = {
  current: "当前工作区",
  none: "无工作区"
};

export const workspaceChatMessages = {
  welcomeBefore: "你想在",
  welcomeAfter: " 中构建什么？",
  welcomeAgent: "想和 {name} 一起做什么？",
  buildAgent: "搭建 Agent",
  buildWorkflow: "编排工作流",
  chat: "Orbit 对话",
  agentSettings: "Agent 配置",
  messages: "会话消息",
  latest: "跳到最新消息",
  loading: "正在读取会话…",
  you: "你",
  tool: "工具调用",
  generating: "正在生成",
  copy: "复制回复",
  copied: "已复制",
  helpful: "有帮助",
  notHelpful: "没帮助",
  delegated: "已委派给 {name}",
  message: "消息",
  placeholder: "随心输入",
  more: "更多操作",
  model: "选择主助手模型",
  send: "发送",
  stop: "停止生成",
  retry: "重试",
  navigation: "消息导航"
};

export const workspaceAssistantMessages = {
  assistant: "Orbit 主助手",
  collapseSpace: "收起 Agent 空间",
  expandSpace: "展开 Agent 空间",
  cancelled: "本轮已停止。",
  currentModel: "当前会话模型",
  partial: "未完成的回复：",
  pending: "本轮提交结果暂未确认，正在查询；不会自动重发。",
  runTask: "运行任务",
  filePrompt: "例如，按照地区汇总销售额",
  spacePrompt: "输入消息，或从空间选择文件运行任务",
  models: "模型配置",
  configure: "请在设置中添加模型",
  attachments: "待发送附件",
  older: "加载更早回合",
  compressing: "正在压缩上下文…"
};

export const workspaceAttachmentsMessages = {
  group: "Skill 附件",
  choose: "选择JSON技能包",
  working: "处理附件…",
  add: "添加 Skill JSON",
  hint: "仅暂存校验，导入与安装分开执行",
  imported: "已导入",
  validated: "校验通过，待导入",
  remove: "移除附件 {name}"
};

export const workspacePreferenceCallsMessages = {
  get_my_profile: "查询个人资料",
  update_my_display_name: "修改本人昵称",
  get_my_theme: "查询界面主题",
  update_my_theme: "修改界面主题",
  get_my_motion_preference: "查询减少动效设置",
  update_my_motion_preference: "修改减少动效设置",
  get_my_interface_language: "查询界面语言",
  update_my_interface_language: "修改界面语言",
  summary: "{count} 次工具调用 · {tool}",
  turn: "第 {ordinal} 轮工具调用",
  active: "本轮工具调用",
  retry: "重试 {count}/{max}",
  retried: "已重试 {count} 次"
};

export const workspaceMessageFilesMessages = {
  remove: "移除 {name}", add: "添加文件或图片", failed: "无法读取文件，请下载原件。", loading: "正在读取…",
  attachments: "消息附件", original: "原件下载", download: "下载 {name}", viewImage: "查看图片", viewText: "展开全文",
};

export const englishWorkspaceMessages = {
  workspaceMessageFiles: {
    remove: "Remove {name}", add: "Add files or images", failed: "Unable to read this file. Download the original to open it.", loading: "Loading…",
    attachments: "Message attachments", original: "Original file", download: "Download {name}", viewImage: "View image", viewText: "Read full text",
  },
  workspacePreferenceCalls: {
    get_my_profile: "Read profile",
    update_my_display_name: "Change display name",
    get_my_theme: "Read theme",
    update_my_theme: "Change theme",
    get_my_motion_preference: "Read motion preference",
    update_my_motion_preference: "Change motion preference",
    get_my_interface_language: "Read interface language",
    update_my_interface_language: "Change interface language",
    summary: "Tool calls ({count}) · {tool}",
    turn: "Tool calls for turn {ordinal}",
    active: "Tool calls for this turn",
    retry: "Retry {count}/{max}",
    retried: "Retries: {count}"
  },
  workspaceShell: {
    chat: "Chat",
    newAgent: "New Agent",
    searchAgents: "Search agents…",
    searchSkills: "Search skills…",
    searchWorkflows: "Search workflows…",
    settings: "Settings",
    toggleSidebar: "Toggle sidebar",
    closeSidebar: "Close sidebar",
    loadAssistant: "Loading assistant…",
    loadChat: "Loading conversation…"
  },
  workspaceSettings: {
    profile: "Profile",
    preferences: "Preferences",
    models: "Models",
    system: "System",
    profileTitle: "Your identity",
    preferencesTitle: "Appearance and interaction",
    modelsTitle: "Manage models",
    systemTitle: "Runtime and connections",
    profileDescription: "Used for your name in conversations and your profile. Stored on this device.",
    preferencesDescription: "Theme, language, and motion preferences.",
    modelsDescription: "Configure models and API keys to share across agents.",
    systemDescription: "Check runtime connections and conversation status.",
    sections: "Settings sections",
    unnamed: "Unnamed",
    done: "Done",
    edit: "Edit profile",
    nickname: "Display name",
    description: "Bio",
    save: "Save changes",
    cancel: "Cancel",
    theme: "Theme",
    colors: "Dark / Light",
    dark: "Dark",
    light: "Light",
    language: "Interface language",
    languageScope: "Applies to navigation, settings, and common chat controls.",
    motion: "Reduce motion",
    motionDescription: "Follow device motion preferences when off",
    runtimeHealth: "Runtime health",
    healthy: "Healthy",
    unhealthy: "Unhealthy",
    bff: "BFF connection",
    sse: "SSE connection",
    sessionCount: "Conversations",
    storage: "Storage location",
    approvals: "Approval protocol",
    enabled: "Enabled",
    connecting: "Connecting",
    connected: "Connected",
    disconnected: "Disconnected"
  },
  workspaceNavigation: {
    home: "Home",
    workspace: "Orbit workspace",
    navigation: "Workspace navigation",
    appearance: "Appearance and settings",
    light: "Switch to light theme",
    dark: "Switch to dark theme",
    settings: "Settings",
    newChat: "New chat",
    moreChats: "More conversations",
    resize: "Resize sidebar"
  },
  workspaceTree: {
    confirmDelete: "Delete “{name}” and its chat history?",
    retry: "Retry",
    loading: "Loading workspaces…",
    label: "Workspaces and recent conversations",
    workspaces: "Workspaces",
    newWorkspace: "New workspace",
    workspaceName: "Workspace name",
    create: "Create",
    newChat: "New chat in {name}",
    workspaceChats: "Conversations in {name}",
    recent: "Recent",
    recentChats: "Recent conversations",
    empty: "No conversations outside a workspace yet"
  },
  workspaceConversation: {
    actions: "Conversation actions for {name}",
    unpin: "Unpin",
    pin: "Pin",
    move: "Move to",
    unassigned: "No workspace (Recent)",
    delete: "Delete"
  },
  workspaceSelector: {
    current: "Current workspace",
    none: "No workspace"
  },
  workspaceChat: {
    welcomeBefore: "What would you like to build in",
    welcomeAfter: "?",
    welcomeAgent: "What would you like to do with {name}?",
    buildAgent: "Build an agent",
    buildWorkflow: "Design a workflow",
    chat: "Orbit conversation",
    agentSettings: "Agent settings",
    messages: "Conversation messages",
    latest: "Jump to latest message",
    loading: "Loading conversation…",
    you: "You",
    tool: "Tool call",
    generating: "Generating",
    copy: "Copy reply",
    copied: "Copied",
    helpful: "Helpful",
    notHelpful: "Not helpful",
    delegated: "Delegated to {name}",
    message: "Message",
    placeholder: "Type a message",
    more: "More actions",
    model: "Choose assistant model",
    send: "Send",
    stop: "Stop generating",
    retry: "Retry",
    navigation: "Message navigation"
  },
  workspaceAssistant: {
    assistant: "Orbit Assistant",
    collapseSpace: "Collapse agent space",
    expandSpace: "Expand agent space",
    cancelled: "This turn was stopped.",
    currentModel: "Current conversation model",
    partial: "Incomplete reply:",
    pending: "Checking whether this turn was submitted. It will not be sent again automatically.",
    runTask: "Run task",
    filePrompt: "For example, summarize sales by region",
    spacePrompt: "Type a message or choose workspace files to run a task",
    models: "Model configuration",
    configure: "Add a model in Settings",
    attachments: "Attachments to send",
    older: "Load earlier turns",
    compressing: "Summarizing context…"
  },
  workspaceAttachments: {
    group: "Skill attachments",
    choose: "Choose a JSON skill package",
    working: "Processing attachment…",
    add: "Add Skill JSON",
    hint: "Validates the package before import and installation.",
    imported: "Imported",
    validated: "Validated, ready to import",
    remove: "Remove attachment {name}"
  }
} satisfies LocaleMessages;

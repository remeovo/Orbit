/** 前端统一错误分类。 */
export type AppErrorKind =
  | "network"
  | "timeout"
  | "canceled"
  | "authentication"
  | "permission"
  | "not-found"
  | "conflict"
  | "validation"
  | "rate-limit"
  | "unavailable"
  | "server"
  | "invalid-response"
  | "storage"
  | "unsupported"
  | "unknown";

/** 仅由前端维护的展示文案；不得用服务端消息填充。 */
export interface ErrorDescription {
  kind: AppErrorKind;
  title: string;
  message: string;
  retryable: boolean;
}

/** 各类错误的默认提示和操作建议。 */
export const errorDescriptions: Record<AppErrorKind, ErrorDescription> = {
  network: {
    kind: "network",
    title: "连接失败",
    message: "无法连接服务，请检查网络连接后重试。",
    retryable: true,
  },
  timeout: {
    kind: "timeout",
    title: "等待超时",
    message: "服务响应时间过长，请稍后重试。",
    retryable: true,
  },
  canceled: {
    kind: "canceled",
    title: "操作已取消",
    message: "操作已取消，可以重新发起。",
    retryable: false,
  },
  authentication: {
    kind: "authentication",
    title: "需要登录",
    message: "登录状态已失效，请重新登录后再试。",
    retryable: false,
  },
  permission: {
    kind: "permission",
    title: "没有操作权限",
    message: "当前账户没有权限执行此操作，请联系管理员。",
    retryable: false,
  },
  "not-found": {
    kind: "not-found",
    title: "内容不存在",
    message: "要访问的内容不存在或已被删除，请刷新列表。",
    retryable: false,
  },
  conflict: {
    kind: "conflict",
    title: "内容已更新",
    message: "内容已发生变化，请刷新后再操作。",
    retryable: false,
  },
  validation: {
    kind: "validation",
    title: "请检查输入",
    message: "提交的内容不符合要求，请检查填写内容后重试。",
    retryable: false,
  },
  "rate-limit": {
    kind: "rate-limit",
    title: "操作过于频繁",
    message: "请求过于频繁，请稍等片刻再试。",
    retryable: true,
  },
  unavailable: {
    kind: "unavailable",
    title: "服务暂不可用",
    message: "服务暂时无法连接，请稍后重试。",
    retryable: true,
  },
  server: {
    kind: "server",
    title: "服务异常",
    message: "服务暂时出现问题，请稍后重试。",
    retryable: true,
  },
  "invalid-response": {
    kind: "invalid-response",
    title: "响应异常",
    message: "收到的数据格式不正确，请刷新页面后重试。",
    retryable: true,
  },
  storage: {
    kind: "storage",
    title: "保存失败",
    message: "无法保存数据，请检查可用存储空间后重试。",
    retryable: false,
  },
  unsupported: {
    kind: "unsupported",
    title: "浏览器不支持",
    message: "当前浏览器不支持此功能，请使用最新版浏览器。",
    retryable: false,
  },
  unknown: {
    kind: "unknown",
    title: "操作未完成",
    message: "操作未能完成，请重试；如果仍有问题，请联系维护人员。",
    retryable: true,
  },
};

/** 已知业务错误码，文案优先于 HTTP 通用分类。新增错误只在此维护映射。 */
export const domainErrors: Record<
  string,
  { kind: AppErrorKind; message: string }
> = {
  BUILDER_INVALID: { kind: "validation", message: "请检查 Agent 方案：名称、职责、模型和技能必须有效；职责最多1300字，偏好最多240字。" },
  BUILDER_BUSY: { kind: "conflict", message: "搭建会话仍在处理中，请停止或等待完成后再操作。" },
  BUILDER_UNAVAILABLE: { kind: "unavailable", message: "搭建服务未连接，请检查 Agent 服务后重试。" },
  BUILDER_NOT_FOUND: { kind: "not-found", message: "搭建会话或 Agent 已不存在，请刷新列表。" },
  BUILDER_CONTEXT_LIMIT: { kind: "validation", message: "搭建会话超过上下文预算，请缩小需求或调整规划模型容量。" },
  BUILDER_FAILED: { kind: "server", message: "搭建操作未完成，当前方案仍保留，请重新加载会话后重试。" },
  WORKFLOW_COMPOSITION_CONTEXT_LIMIT: { kind: "validation", message: "规划上下文过长，请减少所选 Agent 版本或精简职责后重试。未创建草稿。" },
  WORKFLOW_COMPOSITION_TIMEOUT: {
    kind: "timeout",
    message: "规划模型响应超时。请缩小需求、减少所选 Agent 或更换模型后重试。未创建草稿。",
  },
  WORKFLOW_COMPOSITION_MODEL_QUOTA: {
    kind: "unavailable",
    message: "规划模型账户余额或额度不足。请检查服务商计费与限额，或更换模型连接后重试。未创建草稿。",
  },
  WORKFLOW_COMPOSITION_MODEL_FAILED: {
    kind: "unavailable",
    message: "规划模型调用失败。请检查模型连接、API Key、模型能力与服务状态后重试。未创建草稿。",
  },
  WORKFLOW_AGENT_OUTPUT_SCHEMA_INVALID: {
    kind: "validation",
    message: "Agent 的结果不符合固定版本的输出格式。请检查该 Agent 的职责与输出配置，发布修正版后重新绑定；下游节点已跳过。",
  },
  AGENT_UPSTREAM_UNAVAILABLE: {
    kind: "unavailable",
    message: "Agent 运行服务尚未连接，请启动服务后重试。",
  },
  AGENT_NOT_FOUND: {
    kind: "not-found",
    message: "这个 Agent 已不存在，请刷新列表后重新选择。",
  },
  AGENT_VERSION_NOT_FOUND: {
    kind: "not-found",
    message: "所选 Agent 版本不存在，请重新选择版本。",
  },
  AGENT_SKILL_BINDING_INVALID: {
    kind: "validation",
    message: "Agent 绑定的技能不可用，请检查技能安装状态与版本。",
  },
  AGENT_SKILL_PREFLIGHT_FAILED: {
    kind: "validation",
    message: "Agent 技能检查未通过，请检查绑定技能的安装状态与版本。",
  },
  AGENT_SKILL_LOAD_FAILED: {
    kind: "validation",
    message: "Agent 技能加载失败，请检查绑定技能的安装状态与版本。",
  },
  SKILL_REVISION_CONFLICT: { kind: "conflict", message: "技能状态已被更新，已请求刷新；请核对最新状态后重新操作。" },
  SKILL_STATE_CONFLICT: { kind: "conflict", message: "当前技能状态不支持此操作，请刷新并确认状态。" },
  SKILL_DRAFT_IDENTITY_CONFLICT: { kind: "conflict", message: "草稿的技能 ID 和版本号不可修改。" },
  SKILL_HASH_CONFLICT: { kind: "conflict", message: "技能正文已变化，请刷新后重新核对要发布的内容。" },
  SKILL_REFERENCED: { kind: "conflict", message: "此版本仍被 Agent 草稿或历史发布版本引用。" },
  SKILL_VERSION_RECLAIMED: { kind: "conflict", message: "此版本正文已回收，版本身份仍保留。请使用新的版本号。" },
  SKILL_NOT_PUBLISHED: { kind: "validation", message: "技能尚未发布，请由发布者先发布指定版本。" },
  SKILL_UNAVAILABLE_FOR_USE: { kind: "conflict", message: "绑定的技能已停用或撤回，请重新选择可用的已发布版本。" },
  SKILL_PLATFORM_ONLY: { kind: "permission", message: "公共技能由平台维护，组织成员只能读取与使用。" },
  SKILL_CONTEXT_LIMIT: { kind: "validation", message: "技能内容超过模型输入预算，请精简说明后重新上传。" },
  AGENT_CONTEXT_LIMIT: { kind: "validation", message: "Agent 职责与技能合计超过模型输入预算，请精简后保存。" },
  SKILL_STORAGE_LIMIT: { kind: "rate-limit", message: "组织技能存储已达上限，请回收未引用的旧版本，或联系管理员。" },
  SKILL_PACKAGE_NOT_FOUND: {
    kind: "not-found",
    message: "所需技能包不存在，请重新安装技能。",
  },
  SKILL_NOT_INSTALLED: {
    kind: "validation",
    message: "所需技能尚未安装，请先安装后再试。",
  },
  VERSION_MISMATCH: {
    kind: "validation",
    message: "技能版本与绑定版本不一致，请重新选择已安装的版本。",
  },
  SOURCE_MISMATCH: {
    kind: "validation",
    message: "技能来源与绑定配置不一致，请重新绑定技能。",
  },
  REGISTRY_SOURCE_MISMATCH: {
    kind: "validation",
    message: "技能仓库与绑定配置不一致，请检查技能来源。",
  },
  WORKBENCH_FORBIDDEN: { kind: "permission", message: "主助手工具授权已结束或目标不属于当前会话，请重新读取状态。" },
  WORKBENCH_MODEL_UNAVAILABLE: { kind: "unavailable", message: "主助手模型不支持工具或连接不可用，请检查模型配置。" },
  WORKBENCH_MODEL_FAILED: { kind: "server", message: "主助手未完整完成本轮，已产生资源仍保留，请查看操作记录。" },
  WORKBENCH_MODEL_BUDGET: { kind: "rate-limit", message: "运行服务的模型用量已达到预算，请检查模型预算配置。" },
  WORKBENCH_CONTEXT_LIMIT: { kind: "unavailable", message: "这一步暂时未完成。会话和已完成的操作已保留。" },
  WORKBENCH_TOOL_LIMIT: { kind: "rate-limit", message: "本轮工具调用达到上限，请先核对已有操作结果。" },
  WORKBENCH_TOOL_FAILED: { kind: "server", message: "本轮包含未完成的工具调用，请核对操作记录。" },
  WORKBENCH_TIMEOUT: { kind: "timeout", message: "主助手本轮超时，已产生资源保留，请查询后再继续。" },
  WORKBENCH_RESULT_INVALID: { kind: "invalid-response", message: "主助手结果未完整返回，请查询已产生的操作与资源。" },
  WORKBENCH_EXECUTION_FAILED: { kind: "server", message: "主助手执行未完成，已产生资源保留，请查看操作记录。" },
  WORKBENCH_INPUT_INVALID: { kind: "validation", message: "主会话参数无效，请检查模型、输入或分页范围。" },
  WORKBENCH_ATTACHMENT_INVALID: { kind: "validation", message: "JSON 附件结构无效，请上传完整的 Skill 包或 v2 Workflow 草稿。" },
  WORKBENCH_ATTACHMENT_LIMIT: { kind: "validation", message: "附件大小或数量超过上限，请缩小文件或移除旧附件后重试。" },
  WORKBENCH_ATTACHMENT_NOT_FOUND: { kind: "not-found", message: "附件已不可用，请在当前会话重新上传。" },
  PROFILE_CONFLICT: { kind: "conflict", message: "这项资料已更新。当前编辑仍保留，请核对最新资料后再修改。" },
  SETTINGS_THEME_CONFLICT: { kind: "conflict", message: "界面主题已更新，请重新读取后再修改。" },
  SETTINGS_MOTION_CONFLICT: { kind: "conflict", message: "减少动效设置已更新，请重新读取后再修改。" },
  SETTINGS_MOTION_INVALID: { kind: "validation", message: "减少动效只能开启或关闭。" },
  SETTINGS_LANGUAGE_INVALID: { kind: "validation", message: "界面语言只能选择简体中文或 English。" },
  SETTINGS_LANGUAGE_CONFLICT: { kind: "conflict", message: "界面语言已更新，请重新读取后再修改。" },
  SETTINGS_THEME_INVALID: { kind: "validation", message: "界面主题只能选择深色或浅色。" },
  PROFILE_INPUT_INVALID: { kind: "validation", message: "个人资料参数无效，请检查昵称和简介。" },
  WORKBENCH_CONFLICT: { kind: "conflict", message: "主会话已更新，请刷新后继续；已产生的资源仍保留。" },
  WORKBENCH_BUSY: { kind: "conflict", message: "主会话已有活动任务，请等待完成或先停止。" },
  WORKBENCH_READ_ONLY: { kind: "validation", message: "主会话已归档，请恢复后继续。" },
  WORKBENCH_SPACE_NOT_FOUND: { kind: "not-found", message: "工作区不存在，请重新选择。" },
  WORKBENCH_NOT_FOUND: { kind: "not-found", message: "主会话或回合不存在，请重新选择。" },
  WORKBENCH_UNAVAILABLE: { kind: "unavailable", message: "主助手暂不可用，请检查运行服务和模型目录。" },
  WORKBENCH_LIMIT: { kind: "rate-limit", message: "主会话已达到使用上限，请开始新会话或减少任务。" },
  WORKBENCH_FAILED: { kind: "server", message: "主会话操作失败，已保存记录仍保留，请查询状态后再试。" },
  BUILDER_READ_ONLY: { kind: "validation", message: "该设计已归档，请在历史会话中恢复后继续编辑。" },
  BUILDER_WORKFLOW_PENDING: { kind: "validation", message: "请先确认待定问题，并为所有新角色完成独立试跑，再生成 Workflow 草稿。" },
  BUILDER_WORKFLOW_ROLE_MISSING: { kind: "validation", message: "角色配置或测试输入已变化，请先创建当前配置的角色草稿。" },
  BUILDER_WORKFLOW_TEST_FAILED: { kind: "validation", message: "角色尚未通过当前配置的独立测试，请检查真实试跑结果并重新验证。" },
  BUILDER_WORKFLOW_GRAPH_INVALID: { kind: "validation", message: "Workflow 节点、连线或输入映射尚未通过校验，请继续对话修正设计。" },
  BUILDER_RESOURCE_LIMIT: { kind: "validation", message: "本轮累计调用或 token 预留达到上限，方案未保存，请分步完成设计。" },
  BUILDER_TOOL_LIMIT: { kind: "validation", message: "本轮工具调用达到上限，方案未保存，请分步完成设计。" },
  BUILDER_UNDO_UNAVAILABLE: {
    kind: "conflict",
    message: "这项修改已无法撤销，请刷新方案并检查修改记录。",
  },
  BUILDER_CONFLICT: {
    kind: "conflict",
    message: "方案或卡片已在其他位置修改，本地输入仍保留；请检查冲突后再保存。",
  },
  BUILDER_SOURCE_INVALID: {
    kind: "invalid-response",
    message: "方案引用无法通过原文校验，本轮未保存；请检查需求后重试。",
  },
  BUILDER_PROFILE_CHANGED: {
    kind: "conflict",
    message: "配置助手版本已变化，请刷新版本并确认采用后继续。",
  },
  BUILDER_PROFILE_INVALID: {
    kind: "unavailable",
    message: "无法校验配置助手身份与 Skill 版本，请检查运行服务后重试。",
  },
  SKILL_NOT_FOUND: {
    kind: "not-found",
    message: "这个技能已不存在，请刷新技能列表。",
  },
  SKILL_VERSION_CONFLICT: { kind: "conflict", message: "这个技能版本已有不同内容，请使用新版本号。" },
  SKILL_PACKAGE_INVALID: {
    kind: "validation",
    message: "技能包格式不符合要求，请检查技能文件后重新上传。",
  },
  SKILL_LIFECYCLE_BUSY: {
    kind: "conflict",
    message: "有技能操作正在进行，请等待完成后再试。",
  },
  SKILL_DOWNLOAD_FAILED: {
    kind: "unavailable",
    message: "技能下载失败，请检查网络与技能仓库连接后重试。",
  },
  SKILL_UPDATE_NOT_AVAILABLE: {
    kind: "not-found",
    message: "这个技能暂时没有可用更新，请刷新列表确认。",
  },
  SKILL_ROLLBACK_NOT_AVAILABLE: {
    kind: "not-found",
    message: "这个技能没有可回退的版本。",
  },
  REMOTE_REGISTRY_SYNC_FAILED: {
    kind: "unavailable",
    message: "技能仓库连接失败，请检查仓库地址与网络后重试。",
  },
  WORKFLOW_NOT_FOUND: {
    kind: "not-found",
    message: "这份工作流已不存在，请刷新工作流列表。",
  },
  AGENT_REVISION_CONFLICT: {
    kind: "conflict",
    message: "这个 Agent 已被其他窗口更新。当前修改仍保留，请先复制需要保留的内容，再刷新最新配置。",
  },
  AGENT_REVISION_INVALID: {
    kind: "validation",
    message: "Agent 修订号无效，请刷新配置后重试。",
  },
  WORKFLOW_RUN_RETRY_FILES_REQUIRED: { kind: "validation", message: "这次运行使用了工作区文件。请回到工作区重新选择输入文件后运行。" },
  WORKFLOW_MODEL_RETRY_TOO_EARLY: { kind: "conflict", message: "模型供应商要求等待后再试。" },
  WORKFLOW_TOOL_RECONCILIATION_REQUIRED: { kind: "conflict", message: "工具写入结果待核对，请检查外部记录。" },
  WORKFLOW_REGRESSION_REQUIRED: { kind: "conflict", message: "当前草稿需通过发布前回归。" },
  WORKFLOW_REGRESSION_BUSY: { kind: "conflict", message: "当前工作流正在运行回归。" },
  WORKFLOW_REGRESSION_STALE: { kind: "conflict", message: "回归期间草稿或用例已变更，请重新运行回归。" },
  WORKFLOW_REGRESSION_ERROR: { kind: "unavailable", message: "发布前回归未完成，请检查服务后重试。" },
  WORKFLOW_RUN_RETRY_UNAVAILABLE: { kind: "conflict", message: "只有失败的发布版本运行可以使用原输入重跑。" },
  WORKFLOW_RUN_CHECKPOINT_UNAVAILABLE: { kind: "conflict", message: "原运行的检查点缺失或与保存的流程不一致，无法继续。" },
  WORKFLOW_RUN_RECOVERY_UNAVAILABLE: { kind: "conflict", message: "当前运行无法继续，请刷新查看最新状态。" },
  WORKFLOW_START_UNCONFIRMED: { kind: "unavailable", message: "启动结果暂未确认。请刷新运行中心，或重新提交当前确认请求以核对同一次运行。" },
  WORKFLOW_REVISION_CONFLICT: {
    kind: "conflict",
    message: "这份工作流已被更新，请加载最新版本或合并修改后再保存。",
  },
  WORKFLOW_VALIDATION_FAILED: {
    kind: "validation",
    message: "工作流校验未通过，请检查节点配置、连线和必填项。",
  },
  WORKFLOW_STORAGE_FAILED: {
    kind: "storage",
    message: "工作流保存服务暂不可用，请保留当前编辑内容，稍后再试。",
  },
  MASTRA_AGENT_PREPARE_FAILED: {
    kind: "validation",
    message: "Agent 尚未准备就绪，请检查卡片模型配置、连接凭据与授权后重试。",
  },
  CHAT_STREAM_FAILED: {
    kind: "unavailable",
    message: "回复传输中断，请稍后重新发送消息。",
  },
  INVALID_RESPONSE: {
    kind: "invalid-response",
    message: errorDescriptions["invalid-response"].message,
  },
  BROWSER_UNSUPPORTED: {
    kind: "unsupported",
    message: errorDescriptions.unsupported.message,
  },
};

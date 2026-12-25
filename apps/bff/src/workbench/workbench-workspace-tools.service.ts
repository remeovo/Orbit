import { resolveWorkspaceLanguage, type WorkbenchToolCall } from "@orbit/runtime-contracts";
import { Inject, Injectable } from "@nestjs/common";
import { ProfileError, ProfileService } from "../workspace/profile.service.js";
import { SettingsError, SettingsService } from "../workspace/settings.service.js";
import { WorkbenchError } from "./workbench.errors.js";

/** 本地主对话复用资料页的资料与界面偏好服务。 */
@Injectable()
export class WorkbenchWorkspaceTools {
  constructor(@Inject(ProfileService) private readonly profile: ProfileService,
    @Inject(SettingsService) private readonly settings: SettingsService) {}

  /** 按已校验的工具参数读取当前用户设置，或执行可取消的写入。 */
  async execute(call: WorkbenchToolCall, signal: AbortSignal) {
    if (call.tool === "get_my_profile") return { data: { profile: await this.profile.getProfile() }, resources: [] };
    if (call.tool === "get_my_theme") return { data: { theme: (await this.settings.getSettings()).settings.theme }, resources: [] };
    if (call.tool === "get_my_motion_preference") return { data: { reduceMotion: (await this.settings.getSettings()).settings.reduceMotion }, resources: [] };
    if (call.tool === "get_my_interface_language") {
      return { data: { language: resolveWorkspaceLanguage((await this.settings.getSettings()).settings.language) }, resources: [] };
    }
    signal.throwIfAborted();
    try {
      if (call.tool === "update_my_display_name") {
        const { displayName, expectedDisplayName } = call.arguments;
        const saved = await this.profile.updateProfile({ displayName, expected: { displayName: expectedDisplayName } });
        return { data: { profile: saved }, resources: [] };
      }
      if (call.tool === "update_my_theme") {
        const { theme } = await this.settings.patchSettings(call.arguments);
        return { data: { theme }, resources: [] };
      }
      if (call.tool === "update_my_motion_preference") {
        const { reduceMotion } = await this.settings.patchSettings(call.arguments);
        return { data: { reduceMotion }, resources: [] };
      }
      if (call.tool === "update_my_interface_language") {
        const { language } = await this.settings.patchSettings(call.arguments);
        return { data: { language: resolveWorkspaceLanguage(language) }, resources: [] };
      }
      throw new WorkbenchError("WORKBENCH_TOOL_NOT_ALLOWED", "该工具不属于本地工作区配置。", 400);
    } catch (error) {
      if (error instanceof ProfileError || error instanceof SettingsError) throw new WorkbenchError(error.code, error.message, error.status);
      throw error;
    }
  }
}

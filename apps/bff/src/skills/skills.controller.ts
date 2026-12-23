import { Body, Controller, Get, Inject, Param, Post, Put, Res } from "@nestjs/common";
import type { ServerResponse } from "node:http";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { SkillLifecycleConflictError, SkillRegistryService } from "./skill-registry.service.js";
import { SkillPackageVersionConflict } from "./skill-package-storage.js";
import type { SkillPackageInput } from "./skill-types.js";

function writeLifecycleError(res: ServerResponse, error: unknown): boolean {
  if (!(error instanceof SkillLifecycleConflictError)) {
    return false;
  }
  writeJson(
    res,
    409,
    errorPayload("SKILL_LIFECYCLE_BUSY", error.message, {
      current: error.current,
    }),
  );
  return true;
}

@Controller("/api/skills")
export class SkillsController {
  constructor(
    @Inject(SkillRegistryService)
    private readonly skillRegistryService: SkillRegistryService,
  ) {}

  /** Lists known skill packages with source and lifecycle state. */
  @Get()
  async skills(@Res() res: ServerResponse): Promise<void> {
    writeJson(res, 200, { ok: true, skills: await this.skillRegistryService.listSkills() });
  }

  /** Lists recent successful Skill lifecycle audit events. */
  @Get("audit")
  async auditEvents(@Res() res: ServerResponse): Promise<void> {
    writeJson(res, 200, { ok: true, events: await this.skillRegistryService.listAuditEvents() });
  }

  /** Returns SkillHub production readiness summary. */
  @Get("readiness")
  async readiness(@Res() res: ServerResponse): Promise<void> {
    writeJson(res, 200, { ok: true, readiness: await this.skillRegistryService.getReadiness() });
  }

  /** Returns remote registry URL and sync status. */
  @Get("registry")
  async registry(@Res() res: ServerResponse): Promise<void> {
    writeJson(res, 200, { ok: true, registry: await this.skillRegistryService.getRemoteRegistrySettings() });
  }

  /** Updates the remote registry URL used for future syncs and downloads. */
  @Put("registry")
  async updateRegistry(@Body() body: unknown, @Res() res: ServerResponse): Promise<void> {
    const url =
      body && typeof body === "object" && !Array.isArray(body) && typeof (body as { url?: unknown }).url === "string"
        ? (body as { url: string }).url
        : "";
    writeJson(res, 200, { ok: true, registry: await this.skillRegistryService.updateRemoteRegistryUrl(url) });
  }

  /** Synchronizes the configured remote registry index into the local cache. */
  @Post("registry/sync")
  async syncRegistry(@Res() res: ServerResponse): Promise<void> {
    try {
      writeJson(res, 200, { ok: true, registry: await this.skillRegistryService.syncRemoteRegistry() });
    } catch (error) {
      writeJson(
        res,
        502,
        errorPayload("REMOTE_REGISTRY_SYNC_FAILED", error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /** Downloads one remote skill into the local skill store. */
  @Post(":skillId/download")
  async downloadSkill(@Param("skillId") skillId: string, @Res() res: ServerResponse): Promise<void> {
    try {
      const skill = await this.skillRegistryService.downloadSkill(skillId);
      if (!skill) {
        const message = `skill ${skillId} was not found or could not be downloaded`;
        await this.skillRegistryService.auditFailure("download", skillId, "SKILL_NOT_FOUND", message);
        writeJson(res, 404, errorPayload("SKILL_NOT_FOUND", message));
        return;
      }
      writeJson(res, 200, { ok: true, skill });
    } catch (error) {
      if (writeLifecycleError(res, error)) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.skillRegistryService.auditFailure("download", skillId, "SKILL_DOWNLOAD_FAILED", message);
      writeJson(res, 400, errorPayload("SKILL_DOWNLOAD_FAILED", message));
    }
  }

  /** Uploads a custom skill package after validation. */
  @Post("upload")
  async uploadSkill(@Body() body: SkillPackageInput, @Res() res: ServerResponse): Promise<void> {
    return this.savePackage(body, res, false);
  }

  /** Saves a skill in this local library even when a remote registry is configured. */
  @Post("local-packages")
  saveLocally(@Body() body: SkillPackageInput, @Res() res: ServerResponse) {
    return this.savePackage(body, res, true);
  }

  /** Reads an exact local version for download without contacting the registry. */
  @Get(":skillId/versions/:version/package")
  async readPackage(@Param("skillId") skillId: string, @Param("version") version: string, @Res() res: ServerResponse) {
    const pack = await this.skillRegistryService.readCustomPackage(skillId, version);
    res.setHeader("Cache-Control", "no-store");
    if (!pack) return writeJson(res, 404, errorPayload("SKILL_NOT_FOUND", "本机没有此技能版本。"));
    writeJson(res, 200, { ok: true, data: pack });
  }

  private async savePackage(body: SkillPackageInput, res: ServerResponse, localOnly: boolean) {
    try {
      const result = await this.skillRegistryService.uploadCustomSkill(body, localOnly);
      if ("errors" in result) {
        writeJson(res, 400, errorPayload("SKILL_PACKAGE_INVALID", "skill package is invalid", { errors: result.errors }));
        return;
      }
      writeJson(res, 201, { ok: true, skill: result });
    } catch (error) {
      if (writeLifecycleError(res, error)) return;
      if (localOnly && error instanceof SkillPackageVersionConflict) {
        return writeJson(res, 409, errorPayload("SKILL_VERSION_CONFLICT", "此技能版本已有不同内容，请使用新版本号。"));
      }
      throw error;
    }
  }

  /** Installs one downloaded, builtin, or custom skill by id. */
  @Post(":skillId/install")
  async installSkill(@Param("skillId") skillId: string, @Body() body: unknown, @Res() res: ServerResponse): Promise<void> {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const version = typeof input.version === "string" ? input.version : undefined;
    const { sourceType } = input;
    if (sourceType !== undefined && sourceType !== "custom" && sourceType !== "builtin" && sourceType !== "remote") {
      return writeJson(res, 400, errorPayload("SKILL_PACKAGE_INVALID", "unknown skill source"));
    }
    try {
      const skill = await this.skillRegistryService.installSkill(skillId, version, sourceType);
      if (!skill) {
        const message = `skill ${skillId} was not found`;
        await this.skillRegistryService.auditFailure("install", skillId, "SKILL_NOT_FOUND", message);
        writeJson(res, 404, errorPayload("SKILL_NOT_FOUND", message));
        return;
      }
      writeJson(res, 200, { ok: true, skill });
    } catch (error) {
      if (writeLifecycleError(res, error)) {
        return;
      }
      throw error;
    }
  }

  /** Updates one installed remote skill to the newest available version. */
  @Post(":skillId/update")
  async updateSkill(@Param("skillId") skillId: string, @Res() res: ServerResponse): Promise<void> {
    try {
      const skill = await this.skillRegistryService.updateSkill(skillId);
      if (!skill) {
        const message = `skill ${skillId} has no installable update`;
        await this.skillRegistryService.auditFailure("update", skillId, "SKILL_UPDATE_NOT_AVAILABLE", message);
        writeJson(res, 404, errorPayload("SKILL_UPDATE_NOT_AVAILABLE", message));
        return;
      }
      writeJson(res, 200, { ok: true, skill });
    } catch (error) {
      if (writeLifecycleError(res, error)) {
        return;
      }
      throw error;
    }
  }

  /** Rolls one installed skill back to the previous local version. */
  @Post(":skillId/rollback")
  async rollbackSkill(@Param("skillId") skillId: string, @Res() res: ServerResponse): Promise<void> {
    try {
      const skill = await this.skillRegistryService.rollbackSkill(skillId);
      if (!skill) {
        const message = `skill ${skillId} has no local rollback target`;
        await this.skillRegistryService.auditFailure("rollback", skillId, "SKILL_ROLLBACK_NOT_AVAILABLE", message);
        writeJson(res, 404, errorPayload("SKILL_ROLLBACK_NOT_AVAILABLE", message));
        return;
      }
      writeJson(res, 200, { ok: true, skill });
    } catch (error) {
      if (writeLifecycleError(res, error)) {
        return;
      }
      throw error;
    }
  }

  /** Uninstalls one local skill by id while keeping the package locally available. */
  @Post(":skillId/uninstall")
  async uninstallSkill(@Param("skillId") skillId: string, @Res() res: ServerResponse): Promise<void> {
    try {
      const skill = await this.skillRegistryService.uninstallSkill(skillId);
      if (!skill) {
        const message = `skill ${skillId} was not found`;
        await this.skillRegistryService.auditFailure("uninstall", skillId, "SKILL_NOT_FOUND", message);
        writeJson(res, 404, errorPayload("SKILL_NOT_FOUND", message));
        return;
      }
      writeJson(res, 200, { ok: true, skill });
    } catch (error) {
      if (writeLifecycleError(res, error)) {
        return;
      }
      throw error;
    }
  }
}

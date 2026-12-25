import { readCustomSkillFiles, writeSkillPackage } from "./skill-package-storage.js";
import { Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import type {
  RemoteSkillIndexItem,
  RemoteSkillRegistry,
  SkillRegistrySource,
  SkillPackageFile,
  SkillPackageInput,
  SkillPublisher,
  SkillSourceType,
  ValidatedSkillPackage,
} from "./skill-types.js";
import { SKILL_FILE_MAX_BYTES, SkillValidatorService } from "./skill-validator.service.js";

export type SkillStoreOptions = {
  skillsRoot?: string;
  skillDataRoot?: string;
  remoteRegistryUrl?: string;
  registryServiceUrl?: string;
  registryAdminToken?: string;
  /** 私有内嵌目录的读取与下载也使用服务凭据。 */
  registryRequireAuth?: boolean;
  /** Registry HTTP 请求与响应体的总时限，默认 30 秒。 */
  registryRequestTimeoutMs?: number;
};

/** 本地目录只返回已校验的技能摘要，正文用于单包操作。 */
export type StoredSkillPackage = Pick<ValidatedSkillPackage, "manifest"> & {
  sourceType: SkillSourceType;
  packageSha256: string;
};

const MiB = 1024 * 1024;
const registryIndexMaxBytes = 16 * MiB;
// 已校验的包可含 32 个 128 KiB 文本，字符在 JSON 中最多转义为 6 个字节。
const registryPackageMaxBytes = 32 * MiB;

class SkillReadLimitError extends Error {
  constructor(maxBytes: number) {
    super(`Skill content exceeds ${maxBytes >= MiB ? `${maxBytes / MiB} MiB` : `${maxBytes / 1024} KiB`}.`);
  }
}

async function readLimitedText(chunks: AsyncIterable<Uint8Array>, maxBytes: number, preserveBom = false): Promise<string> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: preserveBom });
  const text: string[] = [];
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new SkillReadLimitError(maxBytes);
    text.push(decoder.decode(chunk, { stream: true }));
  }
  text.push(decoder.decode());
  return text.join("");
}

function defaultSkillsRoot(): string {
  const cwdRoot = join(process.cwd(), "skills");
  return existsSync(cwdRoot) ? cwdRoot : join(process.cwd(), "..", "..", "skills");
}

function defaultSkillDataRoot(): string {
  return join(process.cwd(), ".data", "skills");
}

function defaultRemoteRegistryUrl(): string {
  const cwdRegistry = join(process.cwd(), "registries", "default-skill-registry.json");
  return existsSync(cwdRegistry)
    ? cwdRegistry
    : join(process.cwd(), "..", "..", "registries", "default-skill-registry.json");
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isHttpUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

function cleanString(value: unknown, fallback: string, limit = 120): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : fallback;
}

function cleanNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function cleanRegistrySource(value: unknown): SkillRegistrySource {
  return value === "official" || value === "verified" || value === "community" || value === "private"
    ? value
    : "community";
}

function cleanPublisher(value: unknown): SkillPublisher {
  const record = asObject(value);
  const id = cleanString(record.id, "unknown", 80);
  return {
    id,
    name: cleanString(record.name, id, 120),
    verified: record.verified === true,
  };
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function packageSha256(skillPackage: ValidatedSkillPackage): string {
  return sha256Hex(
    JSON.stringify({
      skillPackageVersion: skillPackage.skillPackageVersion ?? "",
      files: [...skillPackage.files]
        .map((file) => ({ path: file.path, content: file.content }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    }),
  );
}

/** Reads and writes skill packages across builtin, downloaded remote, and custom stores. */
@Injectable()
export class SkillStoreService {
  private readonly skillsRoot: string;
  private readonly skillDataRoot: string;
  private readonly remoteRegistryUrl: string;
  private readonly registryServiceUrl?: string;
  private readonly registryAdminToken?: string;
  private readonly registryReadOrigin?: string;
  private readonly registryRequestTimeoutMs: number;

  constructor(
    private readonly validator: SkillValidatorService,
    options: SkillStoreOptions = {},
  ) {
    this.skillsRoot = options.skillsRoot ?? defaultSkillsRoot();
    this.skillDataRoot = options.skillDataRoot ?? defaultSkillDataRoot();
    this.registryServiceUrl = options.registryServiceUrl?.replace(/\/+$/, "");
    this.registryAdminToken = options.registryAdminToken?.trim();
    if (options.registryRequireAuth) {
      if (!this.registryServiceUrl || !this.registryAdminToken) throw new Error("private skill registry requires a URL and credentials");
      this.registryReadOrigin = new URL(this.registryServiceUrl).origin;
    }
    this.registryRequestTimeoutMs = options.registryRequestTimeoutMs ?? 30_000;
    if (!Number.isSafeInteger(this.registryRequestTimeoutMs) || this.registryRequestTimeoutMs < 1) throw new Error("invalid registry request timeout");
    this.remoteRegistryUrl = options.remoteRegistryUrl ?? (this.registryServiceUrl ? `${this.registryServiceUrl}/skills` : defaultRemoteRegistryUrl());
  }

  /** Lists bundled skill packages from the repository skills directory. */
  async listBuiltinPackages(): Promise<StoredSkillPackage[]> {
    return this.readSkillDirectories(this.skillsRoot, "builtin");
  }

  /** Lists previously downloaded remote skill packages. */
  async listDownloadedPackages(): Promise<StoredSkillPackage[]> {
    return this.readVersionedPackages(join(this.skillDataRoot, "remote"), "remote");
  }

  /** Lists uploaded custom skill packages. */
  async listCustomPackages(): Promise<StoredSkillPackage[]> {
    return this.readVersionedPackages(join(this.skillDataRoot, "custom"), "custom");
  }

  /** Exposes the exact files of a saved custom version for export. */
  async readCustomPackage(id: string, version: string) {
    const files = await readCustomSkillFiles(this.skillDataRoot, id, version);
    if (!files) return;
    const validated = this.validator.validatePackage({ files });
    if (validated.ok && validated.package.manifest.id === id && validated.package.manifest.version === version) return { files };
  }

  /** Reads the configured remote registry index. */
  async readRemoteRegistry(remoteRegistryUrl = this.remoteRegistryUrl): Promise<RemoteSkillRegistry> {
    try {
      const raw = await this.readText(remoteRegistryUrl, registryIndexMaxBytes);
      const parsed = asObject(JSON.parse(raw) as unknown);
      const skills = Array.isArray(parsed.skills) ? parsed.skills : [];
      return {
        skills: skills
          .map((item) => this.normalizeRemoteIndexItem(item))
          .filter((item): item is RemoteSkillIndexItem => Boolean(item)),
      };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return { skills: [] };
      }
      throw error;
    }
  }

  /** Reads a remote package JSON referenced by a registry index entry. */
  async readRemotePackage(entry: RemoteSkillIndexItem, remoteRegistryUrl = this.remoteRegistryUrl): Promise<SkillPackageInput> {
    const packageUrl = this.resolvePackageUrl(entry.packageUrl, remoteRegistryUrl);
    const raw = await this.readText(packageUrl, registryPackageMaxBytes, this.shouldPostPackageDownload(packageUrl) ? "POST" : "GET");
    const actualSha256 = sha256Hex(raw);
    if (entry.packageSha256 && entry.packageSha256 !== actualSha256) {
      throw new Error(`skill package hash mismatch for ${entry.id}: expected ${entry.packageSha256}, got ${actualSha256}`);
    }
    const parsed = asObject(JSON.parse(raw) as unknown);
    return {
      ...(parsed.skillPackageVersion === "1.0" ? { skillPackageVersion: "1.0" as const } : {}),
      files: Array.isArray(parsed.files) ? (parsed.files as SkillPackageFile[]) : [],
    };
  }

  /** Returns the built-in default remote registry URL for local development. */
  getDefaultRemoteRegistryUrl(): string {
    return this.remoteRegistryUrl;
  }

  /** Returns whether registry reads are pinned to the standalone Docker registry service. */
  isRegistryServiceManaged(): boolean {
    return Boolean(this.registryServiceUrl);
  }

  /** Publishes a custom package to the standalone registry service when configured. */
  async publishPackageToRegistry(input: SkillPackageInput): Promise<RemoteSkillIndexItem | null> {
    if (!this.registryServiceUrl) {
      return null;
    }
    const response = await fetch(`${this.registryServiceUrl}/admin/publish`, {
      method: "POST",
      signal: AbortSignal.timeout(this.registryRequestTimeoutMs),
      headers: {
        "Content-Type": "application/json",
        ...(this.registryAdminToken ? { Authorization: `Bearer ${this.registryAdminToken}` } : {}),
      },
      body: JSON.stringify({
        package: input,
        source: "private",
        publisher: { id: "local-user", name: "Local User", verified: false },
      }),
    });
    const raw = response.body ? await readLimitedText(response.body, MiB) : "";
    const parsed = raw.trim() ? asObject(JSON.parse(raw) as unknown) : {};
    if (!response.ok || parsed.ok === false) {
      const error = asObject(parsed.error);
      throw new Error(typeof error.message === "string" ? error.message : `failed to publish skill package: ${response.status}`);
    }
    return this.normalizeRemoteIndexItem(parsed.skill);
  }

  /** Writes a validated package to the local downloaded/custom store. */
  async writePackage(sourceType: "remote" | "custom", skillPackage: ValidatedSkillPackage): Promise<void> {
    await writeSkillPackage(this.skillDataRoot, sourceType, skillPackage);
  }

  private async readSkillDirectories(root: string, sourceType: SkillSourceType): Promise<StoredSkillPackage[]> {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const packages: StoredSkillPackage[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillPackage = await this.readPackageAt(join(root, entry.name), sourceType);
      if (skillPackage) packages.push(skillPackage);
    }
    return packages;
  }

  private async readVersionedPackages(root: string, sourceType: "remote" | "custom"): Promise<StoredSkillPackage[]> {
    let skillEntries;
    try {
      skillEntries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const packages: StoredSkillPackage[] = [];
    for (const skillEntry of skillEntries.filter((entry) => entry.isDirectory())) {
      const skillRoot = join(root, skillEntry.name);
      const versionEntries = await readdir(skillRoot, { withFileTypes: true });
      for (const versionEntry of versionEntries.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))) {
        const skillPackage = await this.readPackageAt(join(skillRoot, versionEntry.name), sourceType);
        if (skillPackage) {
          packages.push(skillPackage);
        }
      }
    }
    return packages;
  }

  private async readPackageAt(root: string, sourceType: SkillSourceType): Promise<StoredSkillPackage | null> {
    try {
      const [skillFile, metadataFile] = await Promise.all([
        readLimitedText(createReadStream(join(root, "SKILL.md")), SKILL_FILE_MAX_BYTES),
        readLimitedText(createReadStream(join(root, "skill.json")), SKILL_FILE_MAX_BYTES),
      ]);
      const validated = this.validator.validatePackage(this.validator.packageFromRequiredFiles(skillFile, metadataFile));
      return validated.ok ? { manifest: validated.package.manifest, sourceType, packageSha256: packageSha256(validated.package) } : null;
    } catch (error) {
      if (error instanceof SkillReadLimitError) return null;
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  private async readText(location: string, maxBytes: number, method = "GET"): Promise<string> {
    if (isHttpUrl(location)) {
      const privateRegistry = this.registryReadOrigin === new URL(location).origin;
      const response = await fetch(location, {
        method, signal: AbortSignal.timeout(this.registryRequestTimeoutMs),
        ...(privateRegistry ? { headers: { Authorization: `Bearer ${this.registryAdminToken}` }, redirect: "error" as const } : {}),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`failed to fetch ${location}: ${response.status}`);
      }
      return response.body ? readLimitedText(response.body, maxBytes) : "";
    }
    return readLimitedText(createReadStream(location), maxBytes, true);
  }

  private resolvePackageUrl(packageUrl: string, remoteRegistryUrl: string): string {
    if (isHttpUrl(packageUrl) || packageUrl.startsWith("/")) {
      return packageUrl;
    }
    if (isHttpUrl(remoteRegistryUrl)) {
      return new URL(packageUrl, remoteRegistryUrl).toString();
    }
    return normalize(join(dirname(remoteRegistryUrl), packageUrl));
  }

  private shouldPostPackageDownload(packageUrl: string): boolean {
    if (!this.registryServiceUrl || !packageUrl.startsWith(this.registryServiceUrl)) {
      return false;
    }
    try {
      return new URL(packageUrl).pathname.endsWith("/download");
    } catch {
      return false;
    }
  }

  private normalizeRemoteIndexItem(value: unknown): RemoteSkillIndexItem | null {
    const record = asObject(value);
    if (typeof record.id !== "string" || typeof record.version !== "string" || typeof record.packageUrl !== "string") {
      return null;
    }
    const rating = cleanNumber(record.rating, Number.NaN);
    return {
      id: record.id.trim(),
      version: record.version.trim(),
      packageUrl: record.packageUrl.trim(),
      packageSha256: cleanString(record.packageSha256, "", 128),
      source: cleanRegistrySource(record.source),
      publisher: cleanPublisher(record.publisher),
      downloads: Math.max(0, Math.floor(cleanNumber(record.downloads, 0))),
      rating: Number.isFinite(rating) ? Math.min(5, Math.max(0, rating)) : null,
      deprecated: record.deprecated === true,
      metadata: asObject(record.metadata),
    };
  }
}

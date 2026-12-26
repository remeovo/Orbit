import { Inject, Injectable } from "@nestjs/common";
import { LocalStoreService } from "../storage/local-store.service.js";

export type UserProfile = {
  displayName: string;
  description: string;
};

export const defaultUserProfile: UserProfile = {
  displayName: "本地用户",
  description: "AI Studio operator",
};

function cleanText(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback;
  }
  const next = value.trim();
  return next ? next : fallback;
}

export function normalizeUserProfile(value: unknown): UserProfile {
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    displayName: cleanText(record.displayName, defaultUserProfile.displayName).slice(0, 24),
    description: cleanText(record.description, defaultUserProfile.description).slice(0, 48),
  };
}

/** 资料页与主助手共用的资料校验和同字段冲突。 */
export class ProfileError extends Error {
  constructor(readonly code: "PROFILE_INPUT_INVALID" | "PROFILE_CONFLICT", message: string, readonly status: 400 | 409) { super(message); }
}

@Injectable()
export class ProfileService {
  constructor(@Inject(LocalStoreService) private readonly store: LocalStoreService) {}

  async getProfile(): Promise<UserProfile> {
    return normalizeUserProfile(await this.store.readSection("profile", defaultUserProfile));
  }

  async updateProfile(input: unknown): Promise<UserProfile> {
    if (!input || typeof input !== "object" || Array.isArray(input) || !Object.hasOwn(input, "expected")) {
      return this.store.writeSection("profile", normalizeUserProfile(input));
    }
    const { expected, ...patch } = input as Record<string, unknown>;
    if (!expected || typeof expected !== "object" || Array.isArray(expected)) throw new ProfileError("PROFILE_INPUT_INVALID", "资料修改缺少原值。", 400);
    const original = expected as Record<string, unknown>;
    const fields = Object.keys(patch);
    if (!fields.length || fields.length !== Object.keys(original).length || fields.some(field => {
      if (field !== "displayName" && field !== "description") return true;
      return typeof patch[field] !== "string" || !Object.hasOwn(original, field) || typeof original[field] !== "string";
    })) throw new ProfileError("PROFILE_INPUT_INVALID", "资料修改只能包含昵称或简介，并须提供对应原值。", 400);
    return this.store.updateSection("profile", defaultUserProfile, stored => {
      const current = normalizeUserProfile(stored);
      if (fields.some(field => current[field as keyof UserProfile] !== original[field])) {
        throw new ProfileError("PROFILE_CONFLICT", "这项资料已更新，请重新读取后再修改。", 409);
      }
      return normalizeUserProfile({ ...current, ...patch });
    });
  }
}

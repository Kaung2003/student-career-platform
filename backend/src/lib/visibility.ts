import type { Response } from "express";
import type { AuthTokenPayload } from "./jwt.js";
import type { ProfileVisibility } from "../generated/prisma/client.js";

export const VISIBILITIES = ["PUBLIC", "UNLISTED", "PRIVATE"] as const satisfies readonly ProfileVisibility[];

/** Only PUBLIC profiles may appear in lists: Discover, the sitemap, search. */
export const LISTED = { visibility: "PUBLIC", user: { suspended: false } } as const;

interface GuardedProfile {
  userId: string;
  visibility: ProfileVisibility;
  suspended: boolean;
}

/**
 * Whether this viewer may open a profile by its direct link.
 * PUBLIC and UNLISTED: anyone. PRIVATE: the owner and admins only.
 * Suspended students are hidden from everyone except admins.
 * Callers answer 404 (never 403) on false, so a private profile's existence isn't revealed.
 */
export function canViewProfile(profile: GuardedProfile, viewer: AuthTokenPayload | undefined): boolean {
  const isAdmin = viewer?.role === "ADMIN";
  if (profile.suspended) return isAdmin;
  if (profile.visibility !== "PRIVATE") return true;
  return isAdmin || viewer?.userId === profile.userId;
}

/**
 * Profile responses depend on who is asking (owner/admin can see PRIVATE ones), so no shared
 * cache (Netlify, CDN, proxy) may store them, and only PUBLIC ones may be indexed.
 */
export function setProfileResponseHeaders(res: Response, visibility: ProfileVisibility) {
  res.set("Cache-Control", "private, no-store");
  res.vary("Cookie");
  res.vary("Authorization");
  if (visibility !== "PUBLIC") {
    res.set("X-Robots-Tag", "noindex, nofollow");
  }
}

import { Router } from "express";
import { pipeline } from "stream/promises";
import { optionalAuth } from "../middleware/require-auth.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http.js";
import { getFile, isStorageConfigured, parseFileKey } from "../lib/storage.js";
import { canViewProfile } from "../lib/visibility.js";
import type { AuthTokenPayload } from "../lib/jwt.js";

export const fileRouter = Router();

/**
 * Who may download a file, decided from its key (`<kind>/<ownerId>/<uuid>`):
 * - transcript: the owner and admins only, never anyone else.
 * - resume, project-image: whoever may see the owner's portfolio (PUBLIC/UNLISTED: anyone; PRIVATE: owner + admins).
 */
async function mayDownload(kind: string, ownerId: string, viewer: AuthTokenPayload | undefined): Promise<boolean> {
  if (viewer && (viewer.userId === ownerId || viewer.role === "ADMIN")) return true;
  if (kind === "transcript") return false;

  const profile = await prisma.studentProfile.findUnique({
    where: { userId: ownerId },
    select: { userId: true, visibility: true, user: { select: { suspended: true } } },
  });
  return Boolean(profile && canViewProfile({ ...profile, suspended: profile.user.suspended }, viewer));
}

fileRouter.get("/:kind/:userId/:id", optionalAuth, async (req, res) => {
  const key = `${req.params["kind"]}/${req.params["userId"]}/${req.params["id"]}`;
  const parsed = parseFileKey(key);

  // Same 404 whether the file is missing or not yours to see, so file existence never leaks.
  if (!parsed || !isStorageConfigured() || !(await mayDownload(parsed.kind, parsed.userId, req.auth))) {
    throw new HttpError(404, "File not found");
  }

  const file = await getFile(key);
  if (!file) {
    throw new HttpError(404, "File not found");
  }

  res.set({
    "Content-Type": file.contentType,
    "Content-Disposition": "inline",
    // The answer depends on who asks, so only this browser may keep it, and only briefly.
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
  });
  res.vary("Cookie");
  if (file.size !== undefined) res.set("Content-Length", String(file.size));

  await pipeline(file.body, res);
});

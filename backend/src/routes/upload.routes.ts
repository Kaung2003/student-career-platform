import { Router } from "express";
import multer from "multer";
import { requireAuth } from "../middleware/require-auth.js";
import { FILE_KINDS, isStorageConfigured, putFile, type FileKind } from "../lib/storage.js";
import { sniffFileType } from "../lib/file-type.js";
import { appUrl } from "../lib/email.js";

export const uploadRouter = Router();

uploadRouter.use(requireAuth);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

// Which file formats each kind of upload accepts.
const ALLOWED_MIME: Record<FileKind, string[]> = {
  resume: ["application/pdf"],
  transcript: ["application/pdf"],
  "project-image": ["image/png", "image/jpeg", "image/webp", "image/gif"],
};

function isFileKind(value: unknown): value is FileKind {
  return typeof value === "string" && (FILE_KINDS as readonly string[]).includes(value);
}

uploadRouter.get("/status", (_req, res) => {
  res.json({ configured: isStorageConfigured() });
});

uploadRouter.post("/", upload.single("file"), async (req, res) => {
  if (!isStorageConfigured()) {
    res.status(503).json({ error: "File storage is not configured on this server. Paste a URL instead." });
    return;
  }

  const type = req.body?.["type"];
  if (!isFileKind(type)) {
    res.status(400).json({ error: `type must be one of: ${FILE_KINDS.join(", ")}` });
    return;
  }

  if (!req.file) {
    res.status(400).json({ error: "file is required" });
    return;
  }

  // Trust the file's bytes, not the name or the type the browser claims.
  const actual = sniffFileType(req.file.buffer);
  if (!actual || !ALLOWED_MIME[type].includes(actual)) {
    res.status(400).json({ error: `This file type isn't allowed. Use: ${ALLOWED_MIME[type].join(", ")}` });
    return;
  }

  const key = await putFile(type, req.auth!.userId, req.file.buffer, actual);
  // A link to our own API (same site as the app), never to the bucket: every download is permission-checked.
  res.status(201).json({ url: `${appUrl()}/api/files/${key}` });
});

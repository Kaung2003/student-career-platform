import request from "supertest";
import { CreateBucketCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, resetDatabase, signUp } from "../test/helpers.js";
import { resetStorageClient } from "../lib/storage.js";

/**
 * Real storage round trips against an S3-compatible server (MinIO in CI), not a mock.
 * Skipped unless TEST_S3_ENDPOINT is set, e.g. TEST_S3_ENDPOINT=http://127.0.0.1:9000.
 */
const endpoint = process.env["TEST_S3_ENDPOINT"];
const BUCKET = "scp-test-files";
const ACCESS = process.env["TEST_S3_ACCESS_KEY"] ?? "minioadmin";
const SECRET = process.env["TEST_S3_SECRET_KEY"] ?? "minioadmin";

const PDF = Buffer.from("%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const s3 = endpoint
  ? new S3Client({
      region: "auto",
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: ACCESS, secretAccessKey: SECRET },
    })
  : null;

async function objectsOf(userId: string) {
  const keys: string[] = [];
  for (const kind of ["resume", "transcript", "project-image"]) {
    const res = await s3!.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `${kind}/${userId}/` }));
    keys.push(...(res.Contents ?? []).map((o) => o.Key!));
  }
  return keys;
}

/** The API path of an uploaded file (the returned URL points at the app's own origin). */
const pathOf = (url: string) => new URL(url).pathname;

describe.skipIf(!endpoint)("file storage (real S3-compatible server)", () => {
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const k of ["R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_ACCOUNT_ID"]) saved[k] = process.env[k];
    Object.assign(process.env, {
      R2_ENDPOINT: endpoint,
      R2_ACCESS_KEY_ID: ACCESS,
      R2_SECRET_ACCESS_KEY: SECRET,
      R2_BUCKET_NAME: BUCKET,
    });
    resetStorageClient();
    try {
      await s3!.send(new CreateBucketCommand({ Bucket: BUCKET }));
    } catch (err) {
      if (!/BucketAlready/.test((err as Error).name)) throw err;
    }
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetStorageClient();
  });

  beforeEach(resetDatabase);

  it("stores a PDF and serves it back byte for byte through the API", async () => {
    const { agent, user } = await signUp();
    expect((await agent.get("/api/uploads/status")).body).toEqual({ configured: true });

    const res = await agent.post("/api/uploads").field("type", "resume").attach("file", PDF, { filename: "cv.pdf", contentType: "application/pdf" });
    expect(res.status).toBe(201);
    expect(res.body.url).toMatch(new RegExp(`^http://app\\.test/api/files/resume/${user.id}/[0-9a-f-]{36}$`));

    const file = await request(app).get(pathOf(res.body.url)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(file.headers["cache-control"]).toMatch(/no-store/);
    expect(file.headers["x-robots-tag"]).toMatch(/noindex/);
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
  });

  it("rejects a disguised file (HTML sent as a PDF) and stores nothing", async () => {
    const { agent, user } = await signUp();
    const res = await agent
      .post("/api/uploads")
      .field("type", "resume")
      .attach("file", Buffer.from("<html><script>alert(1)</script></html>"), { filename: "cv.pdf", contentType: "application/pdf" });
    expect(res.status).toBe(400);
    expect(await objectsOf(user.id)).toEqual([]);
  });

  it("follows the owner's portfolio visibility for resumes and project images", async () => {
    const owner = await signUp();
    const other = await signUp();
    const admin = await signUp({ role: "ADMIN" });

    const resume = pathOf((await owner.agent.post("/api/uploads").field("type", "resume").attach("file", PDF, "cv.pdf")).body.url);
    const image = pathOf((await owner.agent.post("/api/uploads").field("type", "project-image").attach("file", PNG, "shot.png")).body.url);

    // UNLISTED (default): anyone with the link.
    expect((await request(app).get(resume)).status).toBe(200);
    expect((await request(app).get(image)).status).toBe(200);

    // PRIVATE: owner and admins only; everyone else gets the same 404 as a missing file.
    await owner.agent.put("/api/profile/me").send({ visibility: "PRIVATE" }).expect(200);
    for (const path of [resume, image]) {
      expect((await request(app).get(path)).status).toBe(404);
      expect((await other.agent.get(path)).status).toBe(404);
      expect((await owner.agent.get(path)).status).toBe(200);
      expect((await admin.agent.get(path)).status).toBe(200);
    }
  });

  it("never shows a transcript to anyone but its owner and admins, even on a PUBLIC profile", async () => {
    const owner = await signUp();
    const other = await signUp();
    const admin = await signUp({ role: "ADMIN" });
    await owner.agent.put("/api/profile/me").send({ visibility: "PUBLIC" }).expect(200);

    const transcript = pathOf((await owner.agent.post("/api/uploads").field("type", "transcript").attach("file", PDF, "t.pdf")).body.url);
    expect((await request(app).get(transcript)).status).toBe(404);
    expect((await other.agent.get(transcript)).status).toBe(404);
    expect((await owner.agent.get(transcript)).status).toBe(200);
    expect((await admin.agent.get(transcript)).status).toBe(200);
  });

  it("deletes every uploaded file when the student deletes their account", async () => {
    const { agent, user, password } = await signUp();
    await agent.post("/api/uploads").field("type", "resume").attach("file", PDF, "cv.pdf").expect(201);
    await agent.post("/api/uploads").field("type", "transcript").attach("file", PDF, "t.pdf").expect(201);
    await agent.post("/api/uploads").field("type", "project-image").attach("file", PNG, "p.png").expect(201);
    expect(await objectsOf(user.id)).toHaveLength(3);

    await agent.delete("/api/account").send({ password }).expect(204);
    expect(await objectsOf(user.id)).toEqual([]);
  });

  it("deletes the files when an admin deletes the account, and leaves other students' files alone", async () => {
    const student = await signUp();
    const bystander = await signUp();
    const admin = await signUp({ role: "ADMIN" });
    await student.agent.post("/api/uploads").field("type", "resume").attach("file", PDF, "cv.pdf").expect(201);
    await bystander.agent.post("/api/uploads").field("type", "resume").attach("file", PDF, "cv.pdf").expect(201);

    await admin.agent.delete(`/api/admin/users/${student.user.id}`).expect(204);
    expect(await objectsOf(student.user.id)).toEqual([]);
    expect(await objectsOf(bystander.user.id)).toHaveLength(1);
  });
});

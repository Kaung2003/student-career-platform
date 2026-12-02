import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { app, resetDatabase, signUp } from "../test/helpers.js";
import { sniffFileType } from "../lib/file-type.js";
import { parseFileKey } from "../lib/storage.js";

// These run without any storage configured (like production today). Real storage is covered by
// files.integration.test.ts, which runs against an S3-compatible server when TEST_S3_ENDPOINT is set.
beforeEach(resetDatabase);

const PDF = Buffer.from("%PDF-1.7\n%test\n");

describe("file type check", () => {
  it("recognises real files by their bytes", () => {
    expect(sniffFileType(PDF)).toBe("application/pdf");
    expect(sniffFileType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniffFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffFileType(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(sniffFileType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  });

  it("rejects anything else, whatever it's called", () => {
    expect(sniffFileType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffFileType(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffFileType(Buffer.alloc(0))).toBeNull();
  });
});

describe("file keys", () => {
  it("only accepts the exact <kind>/<userId>/<uuid> shape", () => {
    const id = "0b5f3c1e-8f7a-4c2d-9e6b-1a2b3c4d5e6f";
    expect(parseFileKey(`resume/clabc12345/${id}`)).toEqual({ kind: "resume", userId: "clabc12345" });
    expect(parseFileKey(`avatar/clabc12345/${id}`)).toBeNull();
    expect(parseFileKey(`resume/../../etc/${id}`)).toBeNull();
    expect(parseFileKey(`resume/clabc12345/${id}/extra`)).toBeNull();
  });
});

describe("without storage configured", () => {
  it("says uploads are off, refuses uploads cleanly, and serves no files", async () => {
    const { agent, user } = await signUp();

    expect((await agent.get("/api/uploads/status")).body).toEqual({ configured: false });

    const upload = await agent.post("/api/uploads").field("type", "resume").attach("file", PDF, "cv.pdf");
    expect(upload.status).toBe(503);

    const file = await request(app).get(`/api/files/resume/${user.id}/0b5f3c1e-8f7a-4c2d-9e6b-1a2b3c4d5e6f`);
    expect(file.status).toBe(404);
  });

  it("requires a login to upload", async () => {
    const res = await request(app).post("/api/uploads").field("type", "resume").attach("file", PDF, "cv.pdf");
    expect(res.status).toBe(401);
  });
});

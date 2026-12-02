import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { app, resetDatabase, signUp } from "../test/helpers.js";
import { prisma } from "../lib/prisma.js";

beforeEach(resetDatabase);

type Visibility = "PUBLIC" | "UNLISTED" | "PRIVATE";

/** A student with a recognisable headline and the given visibility, set through the real API. */
async function student(visibility: Visibility, name = `${visibility} Student`) {
  const s = await signUp({ name });
  const res = await s.agent.put("/api/profile/me").send({ visibility, headline: `${visibility} headline`, skills: ["Rust"] });
  expect(res.status).toBe(200);
  expect(res.body.profile.visibility).toBe(visibility);
  return s;
}

const discover = async (q?: string) =>
  (await request(app).get("/api/public").query(q ? { q } : {})).body.profiles as { slug: string }[];
const sitemap = async () => (await request(app).get("/api/public/sitemap")).body.profiles as { slug: string }[];

describe("profile visibility setting", () => {
  it("makes new students UNLISTED by default", async () => {
    const s = await signUp();
    const me = await s.agent.get("/api/profile/me");
    expect(me.body.profile.visibility).toBe("UNLISTED");
  });

  it("rejects unknown values and keeps the old setting", async () => {
    const s = await student("PUBLIC");
    const bad = await s.agent.put("/api/profile/me").send({ visibility: "EVERYONE" });
    expect(bad.status).toBe(400);
    expect((await s.agent.get("/api/profile/me")).body.profile.visibility).toBe("PUBLIC");
  });

  it("keeps the setting when other fields are saved without it", async () => {
    const s = await student("PRIVATE");
    await s.agent.put("/api/profile/me").send({ headline: "New headline" }).expect(200);
    expect((await s.agent.get("/api/profile/me")).body.profile.visibility).toBe("PRIVATE");
  });

  it("can't be changed without logging in", async () => {
    const res = await request(app).put("/api/profile/me").send({ visibility: "PUBLIC" });
    expect(res.status).toBe(401);
  });
});

describe("Discover and sitemap", () => {
  it("list PUBLIC students only", async () => {
    const pub = await student("PUBLIC");
    const unl = await student("UNLISTED");
    const priv = await student("PRIVATE");

    const listed = (await discover()).map((p) => p.slug);
    expect(listed).toContain(pub.slug);
    expect(listed).not.toContain(unl.slug);
    expect(listed).not.toContain(priv.slug);

    const mapped = (await sitemap()).map((p) => p.slug);
    expect(mapped).toEqual([pub.slug]);
  });

  it("never return hidden students from a search, even by exact name or skill", async () => {
    await student("PUBLIC", "Ada Public");
    const unl = await student("UNLISTED", "Ada Unlisted");
    const priv = await student("PRIVATE", "Ada Private");

    for (const q of ["Ada", "Ada Private", "Ada Unlisted", "PRIVATE headline", "Rust"]) {
      const slugs = (await discover(q)).map((p) => p.slug);
      expect(slugs, q).not.toContain(unl.slug);
      expect(slugs, q).not.toContain(priv.slug);
    }
  });

  it("drop a student as soon as they switch from PUBLIC to PRIVATE", async () => {
    const s = await student("PUBLIC");
    expect((await discover()).map((p) => p.slug)).toContain(s.slug);
    await s.agent.put("/api/profile/me").send({ visibility: "PRIVATE" }).expect(200);
    expect(await discover()).toEqual([]);
    expect(await sitemap()).toEqual([]);
  });
});

describe("direct portfolio link", () => {
  it("opens PUBLIC and UNLISTED profiles for anyone", async () => {
    for (const v of ["PUBLIC", "UNLISTED"] as const) {
      const s = await student(v);
      const res = await request(app).get(`/api/public/${s.slug}`);
      expect(res.status, v).toBe(200);
      expect(res.body.visibility).toBe(v);
    }
  });

  it("hides PRIVATE profiles from visitors and other students with the same 404 as a missing one", async () => {
    const priv = await student("PRIVATE");
    const other = await signUp();

    const anon = await request(app).get(`/api/public/${priv.slug}`);
    const asOther = await other.agent.get(`/api/public/${priv.slug}`);
    const missing = await request(app).get("/api/public/no-such-student");

    for (const res of [anon, asOther]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(missing.body);
      expect(JSON.stringify(res.body)).not.toContain("PRIVATE headline");
    }
  });

  it("does not accept a forged legacy token for a PRIVATE profile", async () => {
    const priv = await student("PRIVATE");
    const res = await request(app).get(`/api/public/${priv.slug}`).set("Authorization", "Bearer not-a-real-token");
    expect(res.status).toBe(404);
  });

  it("shows a PRIVATE profile to its owner and to admins", async () => {
    const priv = await student("PRIVATE");
    const admin = await signUp({ role: "ADMIN" });

    const own = await priv.agent.get(`/api/public/${priv.slug}`);
    expect(own.status).toBe(200);
    expect(own.body.headline).toBe("PRIVATE headline");

    expect((await admin.agent.get(`/api/public/${priv.slug}`)).status).toBe(200);
  });

  it("does not count views of a PRIVATE profile from people who can't see it", async () => {
    const priv = await student("PRIVATE");
    await request(app).get(`/api/public/${priv.slug}`).set("x-nf-client-connection-ip", "203.0.113.9").expect(404);
    await new Promise((r) => setTimeout(r, 200));
    expect((await priv.agent.get("/api/profile/me/views")).body.total).toBe(0);
  });

  it("still hides suspended students, even PUBLIC ones, everywhere", async () => {
    const s = await student("PUBLIC");
    await prisma.user.update({ where: { id: s.user.id }, data: { suspended: true } });
    expect((await request(app).get(`/api/public/${s.slug}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/${s.slug}/comments`)).status).toBe(404);
    expect(await discover()).toEqual([]);
    expect(await sitemap()).toEqual([]);
  });
});

describe("comments on hidden profiles", () => {
  it("can't be read, posted or deleted by others on a PRIVATE profile", async () => {
    const priv = await student("PRIVATE");
    const visitor = await signUp();

    // Written while the profile was still visible.
    await priv.agent.put("/api/profile/me").send({ visibility: "UNLISTED" }).expect(200);
    const posted = await visitor.agent.post(`/api/public/${priv.slug}/comments`).send({ body: "Secret note" });
    expect(posted.status).toBe(201);
    await priv.agent.put("/api/profile/me").send({ visibility: "PRIVATE" }).expect(200);

    const read = await request(app).get(`/api/public/${priv.slug}/comments`);
    expect(read.status).toBe(404);
    expect(JSON.stringify(read.body)).not.toContain("Secret note");
    expect((await visitor.agent.get(`/api/public/${priv.slug}/comments`)).status).toBe(404);
    expect((await visitor.agent.post(`/api/public/${priv.slug}/comments`).send({ body: "hi" })).status).toBe(404);
    expect((await visitor.agent.delete(`/api/public/${priv.slug}/comments/${posted.body.comment.id}`)).status).toBe(404);

    // The owner still sees and manages them.
    const own = await priv.agent.get(`/api/public/${priv.slug}/comments`);
    expect(own.status).toBe(200);
    expect(own.body.comments).toHaveLength(1);
  });

  it("work as before on UNLISTED profiles", async () => {
    const unl = await student("UNLISTED");
    const visitor = await signUp();
    expect((await visitor.agent.post(`/api/public/${unl.slug}/comments`).send({ body: "Nice" })).status).toBe(201);
    expect((await request(app).get(`/api/public/${unl.slug}/comments`)).body.comments).toHaveLength(1);
  });
});

describe("caching and indexing headers", () => {
  it("never lets a shared cache store profile answers", async () => {
    for (const v of ["PUBLIC", "UNLISTED", "PRIVATE"] as const) {
      const s = await student(v);
      for (const res of [await s.agent.get(`/api/public/${s.slug}`), await request(app).get(`/api/public/${s.slug}`)]) {
        expect(res.headers["cache-control"], v).toMatch(/no-store/);
      }
      const vary = (await s.agent.get(`/api/public/${s.slug}`)).headers["vary"] ?? "";
      expect(vary).toMatch(/Cookie/);
    }
    expect((await request(app).get("/api/public/missing")).headers["cache-control"]).toMatch(/no-store/);
  });

  it("asks search engines not to index anything but PUBLIC profiles", async () => {
    const pub = await student("PUBLIC");
    const unl = await student("UNLISTED");
    const priv = await student("PRIVATE");

    expect((await request(app).get(`/api/public/${pub.slug}`)).headers["x-robots-tag"]).toBeUndefined();
    expect((await request(app).get(`/api/public/${unl.slug}`)).headers["x-robots-tag"]).toMatch(/noindex/);
    expect((await priv.agent.get(`/api/public/${priv.slug}`)).headers["x-robots-tag"]).toMatch(/noindex/);
  });
});

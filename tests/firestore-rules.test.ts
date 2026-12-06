import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const suite = emulatorAvailable ? describe : describe.skip;
const projectId = "demo-quiz-rules";
const memberUid = "member-ana";
const packPath = "perguntas/mitologia.json";
const matchPath = "partidas/partida_demo/partida.json";
const docId = (path: string) => encodeURIComponent(path).replaceAll(".", "%2E");
let testEnv: RulesTestEnvironment;

function fileRecord(path: string) {
  const segments = path.split("/");
  return {
    id: docId(path),
    path,
    name: segments.at(-1)!,
    content: "{}",
    parentPath: segments.slice(0, -1).join("/"),
    modifiedTime: "2026-12-06T00:00:00.000Z",
    ancestors: segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join("/"))
  };
}

async function seedMember() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "members", memberUid), {
      username: "ana",
      active: true,
      validAfter: 0
    });
  });
}

async function seedMemberAndFile(path: string) {
  await seedMember();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "files", docId(path)), fileRecord(path));
  });
}

function memberDb() {
  return testEnv.authenticatedContext(memberUid, {
    email: "ana@members.quiz-club.invalid",
    email_verified: true,
    auth_time: 2
  }).firestore();
}

suite("Firestore member rules", () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId,
      firestore: { rules: readFileSync(resolve("firestore.rules"), "utf8") }
    });
  });

  afterEach(async () => testEnv.clearFirestore());
  afterAll(async () => testEnv.cleanup());

  it("does not let a member relabel a question pack as a match to edit it", async () => {
    await seedMemberAndFile(packPath);
    const db = memberDb();
    const packRef = doc(db, "files", docId(packPath));

    await assertSucceeds(getDoc(packRef));
    await assertFails(updateDoc(packRef, {
      path: "partidas/partida_falsa/partida.json",
      content: "alterado pelo jogador"
    }));
  });

  it("does not let a member create match-shaped data at a question-pack document ID", async () => {
    await seedMember();
    const db = memberDb();
    const forgedPack = {
      ...fileRecord(packPath),
      path: "partidas/partida_falsa/evil.json",
      parentPath: "partidas/partida_falsa",
      ancestors: ["partidas", "partidas/partida_falsa"],
      content: "conteúdo escolhido pelo jogador"
    };

    await assertFails(setDoc(doc(db, "files", docId(packPath)), forgedPack));
  });

  it("does not let a member index a match file as a question pack", async () => {
    await seedMemberAndFile(matchPath);
    const db = memberDb();
    const matchRef = doc(db, "files", docId(matchPath));

    await assertFails(updateDoc(matchRef, { ancestors: ["partidas", "perguntas"] }));
    await assertFails(updateDoc(matchRef, { parentPath: "perguntas" }));
  });

  it("does not let a member create a match file indexed as a question pack", async () => {
    await seedMember();
    const db = memberDb();
    const forgedMatch = {
      ...fileRecord(matchPath),
      ancestors: ["partidas", "perguntas"]
    };

    await assertFails(setDoc(doc(db, "files", docId(matchPath)), forgedMatch));
  });

  it("allows an active member to create a file inside the match namespace", async () => {
    await seedMember();
    const db = memberDb();

    await assertSucceeds(setDoc(doc(db, "files", docId(matchPath)), fileRecord(matchPath)));
  });

  it("allows an active member to update a file that already belongs to a match", async () => {
    await seedMemberAndFile(matchPath);
    const db = memberDb();
    const matchRef = doc(db, "files", docId(matchPath));

    await assertSucceeds(updateDoc(matchRef, {
      content: "{\"status\":\"in_progress\"}",
      modifiedTime: "2026-12-06T00:01:00.000Z"
    }));
  });

  it("allows only the verified admin to change question packs", async () => {
    await seedMemberAndFile(packPath);
    const db = testEnv.authenticatedContext("quiz-admin", {
      email: "qquizherbert@gmail.com",
      email_verified: true,
      auth_time: 2
    }).firestore();
    const packRef = doc(db, "files", docId(packPath));

    await assertSucceeds(updateDoc(packRef, { content: "alterado pelo admin" }));
  });
});

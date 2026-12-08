import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, writeBatch } from "firebase/firestore";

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

  it("allows a member to create the initial snapshot once while blocking later edits", async () => {
    await seedMember();
    const db = memberDb();
    const snapshotPath = "partidas/partida_demo/perguntas_snapshot.json";
    const snapshotRef = doc(db, "files", docId(snapshotPath));

    await assertSucceeds(setDoc(snapshotRef, fileRecord(snapshotPath)));
    await assertFails(updateDoc(snapshotRef, { content: "snapshot adulterado" }));
  });

  it("allows an active member to update a file that already belongs to a match", async () => {
    const participantPath = `partidas/partida_demo/participantes/jogador_${memberUid}.json`;
    await seedMemberAndFile(participantPath);
    const db = memberDb();
    const participantRef = doc(db, "files", docId(participantPath));

    await assertSucceeds(updateDoc(participantRef, {
      content: "{\"playerId\":\"jogador_member-ana\"}",
      modifiedTime: "2026-12-06T00:01:00.000Z"
    }));
  });

  it("blocks active members from creating or editing authoritative result files", async () => {
    await seedMember();
    const db = memberDb();
    const ownResultPath = `partidas/partida_demo/resultados/jogador_${memberUid}.json`;
    const ownResultRef = doc(db, "files", docId(ownResultPath));

    await assertFails(setDoc(ownResultRef, fileRecord(ownResultPath)));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "files", docId(ownResultPath)), fileRecord(ownResultPath));
    });
    await assertFails(updateDoc(ownResultRef, {
      content: "{\"playerId\":\"jogador_member-ana\"}",
      modifiedTime: "2026-12-06T00:01:00.000Z"
    }));
  });

  it("does not let a member create or change another player's result", async () => {
    await seedMember();
    const otherResultPath = "partidas/partida_demo/resultados/jogador_outro.json";
    const db = memberDb();
    const otherResultRef = doc(db, "files", docId(otherResultPath));

    await assertFails(setDoc(otherResultRef, fileRecord(otherResultPath)));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "files", docId(otherResultPath)), fileRecord(otherResultPath));
    });
    await assertFails(updateDoc(otherResultRef, { content: "resultado adulterado" }));
  });

  it("does not let a member change a match manifest or question snapshot", async () => {
    await seedMemberAndFile(matchPath);
    const snapshotPath = "partidas/partida_demo/perguntas_snapshot.json";
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "files", docId(snapshotPath)), fileRecord(snapshotPath));
    });
    const db = memberDb();

    await assertFails(updateDoc(doc(db, "files", docId(matchPath)), {
      content: JSON.stringify({ matchId: "partida_demo", status: "in_progress", roster: [
        { playerId: `jogador_${memberUid}`, displayName: "Ana" }
      ] })
    }));
    await assertFails(updateDoc(doc(db, "files", docId(snapshotPath)), {
      content: "snapshot adulterado"
    }));
  });

  it("does not let a member change the open-match index after creation", async () => {
    await seedMember();
    const db = memberDb();
    const indexRef = doc(db, "openMatches", "partida_demo");
    await assertFails(setDoc(indexRef, {
      matchId: "partida_demo",
      open: true,
      manifest: "{}",
      modifiedTime: "2026-12-06T00:00:00.000Z"
    }));

    const batch = writeBatch(db);
    batch.set(doc(db, "files", docId(matchPath)), fileRecord(matchPath));
    batch.set(indexRef, {
      matchId: "partida_demo",
      open: true,
      manifest: "{}",
      modifiedTime: "2026-12-06T00:00:00.000Z"
    });
    await assertSucceeds(batch.commit());

    await assertFails(updateDoc(indexRef, {
      open: false,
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

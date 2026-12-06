import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleDriveDriver } from "../../src/services/google-drive.js";

afterEach(() => vi.unstubAllGlobals());

describe("Google Drive root folder", () => {
  it("can switch to the folder selected in Google Picker", () => {
    const driver = new GoogleDriveDriver(() => "token", "initial-folder");
    driver.setRootFolderId("picked-folder");
    expect(driver.rootFolderId).toBe("picked-folder");
  });

  it("rejects an empty root folder ID", () => {
    const driver = new GoogleDriveDriver(() => "token", "initial-folder");
    expect(() => driver.setRootFolderId(" ")).toThrow(/pasta raiz/i);
  });

  it("reads a question file selected through Google Picker", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("{\"packId\":\"demo\"}", { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const driver = new GoogleDriveDriver(() => "token", "group-folder");

    await expect(driver.readSelectedFile("picker-file-id")).resolves.toContain("demo");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://www.googleapis.com/drive/v3/files/picker-file-id?alt=media"
    );
  });

  it("walks nested folders when listing descendants", async () => {
    const manifest = JSON.stringify({ matchId: "partida_abc", status: "open" });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/files") && url.searchParams.has("q")) {
        const q = url.searchParams.get("q") ?? "";
        if (q.includes("'root-folder' in parents") && q.includes("mimeType =")) {
          return new Response(JSON.stringify({ files: [{ id: "partidas-folder" }] }), { status: 200 });
        }
        if (q.includes("'partidas-folder' in parents")) {
          return new Response(JSON.stringify({ files: [{
            id: "match-folder", name: "partida_abc",
            mimeType: "application/vnd.google-apps.folder"
          }] }), { status: 200 });
        }
        if (q.includes("'match-folder' in parents")) {
          return new Response(JSON.stringify({ files: [{
            id: "manifest-file", name: "partida.json", mimeType: "application/json",
            modifiedTime: "2026-12-06T00:00:00.000Z"
          }] }), { status: 200 });
        }
      }
      if (url.pathname.endsWith("/files/manifest-file")) return new Response(manifest, { status: 200 });
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const driver = new GoogleDriveDriver(() => "token", "root-folder");

    await expect(driver.listDescendants("partidas")).resolves.toMatchObject([{
      id: "manifest-file",
      path: "partidas/partida_abc/partida.json",
      parentPath: "partidas/partida_abc",
      ancestors: ["partidas", "partidas/partida_abc"],
      content: manifest
    }]);
  });
});

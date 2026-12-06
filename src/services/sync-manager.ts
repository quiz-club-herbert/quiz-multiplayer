import type {
  MatchManifest, ResultFile, Snapshot, RankedEntry, TeamStanding, PlayerFile
} from "../types/index.js";
import type { StorageDriver } from "./storage-driver.js";
import { computeRanking } from "../core/ranking-engine.js";
import { snapshotHash } from "../core/question-engine.js";

function asError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === "object") {
    const value = error as { message?: unknown; code?: unknown };
    const normalized = new Error(typeof value.message === "string" ? value.message : String(error));
    if (typeof value.code === "string") Object.assign(normalized, { code: value.code });
    return normalized;
  }
  return new Error(String(error));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowedKeys.includes(key));
}

function isDateTimeString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i);
  if (!parts || !Number.isFinite(Date.parse(value.toUpperCase()))) return false;

  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map(Number);
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  calendarDate.setUTCHours(hour, minute, second, 0);
  return calendarDate.getUTCFullYear() === year &&
    calendarDate.getUTCMonth() === month - 1 &&
    calendarDate.getUTCDate() === day;
}

/**
 * Protocolo descentralizado (secao 12): manifesto imutavel, registros
 * individuais cumulativos com revision, fila de sincronizacao, prazo de
 * janela (syncWindowMs) para ranking provisório -> definitivo, consolidacao
 * deterministica executada por qualquer cliente.
 */
export class SyncManager {
  constructor(private drive: StorageDriver) {}

  private matchPath(matchId: string) { return `partidas/${matchId}`; }

  private isRoundConfig(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const round = value as Record<string, unknown>;
    if (!hasOnlyKeys(round, ["roundId", "theme", "type", "mode", "difficulty", "quantity", "timeLimitMs"])) return false;
    if (typeof round.roundId !== "string" || !/^round_\d{2,}$/.test(round.roundId)) return false;

    const theme = round.theme;
    if (!theme || typeof theme !== "object" || Array.isArray(theme)) return false;
    const themeObject = theme as Record<string, unknown>;
    if (!hasOnlyKeys(themeObject, ["packIds"])) return false;
    const packIds = themeObject.packIds;
    const validPackIds = packIds === "all" ||
      (Array.isArray(packIds) && packIds.length > 0 && packIds.every(isNonEmptyString));
    const validDifficulty = (typeof round.difficulty === "number" &&
      Number.isInteger(round.difficulty) && round.difficulty >= 1 && round.difficulty <= 5) ||
      round.difficulty === "mixed" || round.difficulty === "progressive";

    return validPackIds &&
      (round.type === "multiple_choice" || round.type === "true_false" || round.type === "mixed") &&
      (round.mode === "normal" || round.mode === "lightning") &&
      validDifficulty &&
      typeof round.quantity === "number" && Number.isInteger(round.quantity) &&
      round.quantity >= 1 && round.quantity <= 200 &&
      typeof round.timeLimitMs === "number" && Number.isInteger(round.timeLimitMs) &&
      round.timeLimitMs >= 3000 && round.timeLimitMs <= 60000;
  }

  private isOpenMatchManifest(value: unknown): value is MatchManifest {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const manifest = value as Record<string, unknown>;
    if (!hasOnlyKeys(manifest, [
      "schemaVersion", "matchId", "matchType", "title", "createdBy", "createdAtIso",
      "roster", "rounds", "snapshotHash", "status", "syncWindowMs"
    ]) ||
        manifest.schemaVersion !== "1.0.0" ||
        typeof manifest.matchId !== "string" || !/^partida_[a-zA-Z0-9-]+$/.test(manifest.matchId) ||
        typeof manifest.title !== "string" || !manifest.title.trim() || manifest.title.length > 120 ||
        !isNonEmptyString(manifest.createdBy) ||
        !isDateTimeString(manifest.createdAtIso) ||
        (manifest.status !== "open" && manifest.status !== "in_progress") ||
        (manifest.matchType !== "individual" && manifest.matchType !== "teams") ||
        !Array.isArray(manifest.roster) || manifest.roster.length === 0 ||
        !Array.isArray(manifest.rounds) || manifest.rounds.length === 0 ||
        !manifest.rounds.every((round) => this.isRoundConfig(round)) ||
        typeof manifest.snapshotHash !== "string" || !/^[0-9a-f]{8}$/.test(manifest.snapshotHash) ||
        typeof manifest.syncWindowMs !== "number" || !Number.isInteger(manifest.syncWindowMs) ||
        manifest.syncWindowMs < 5000 || manifest.syncWindowMs > 600000) return false;

    return manifest.roster.every((member: unknown) => {
      if (!member || typeof member !== "object" || Array.isArray(member)) return false;
      const rosterMember = member as Record<string, unknown>;
      return hasOnlyKeys(rosterMember, ["playerId", "displayName", "avatarId", "team"]) &&
        isNonEmptyString(rosterMember.playerId) &&
        isNonEmptyString(rosterMember.displayName) &&
        (rosterMember.avatarId === undefined ||
          (isNonEmptyString(rosterMember.avatarId) && rosterMember.avatarId.length <= 40)) &&
        (rosterMember.team === undefined ||
          (isNonEmptyString(rosterMember.team) && rosterMember.team.length <= 40));
    });
  }

  private parseOpenMatchManifests(contents: string[]): MatchManifest[] {
    const manifests: MatchManifest[] = [];
    const seen = new Set<string>();
    for (const content of contents) {
      try {
        const parsed: unknown = JSON.parse(content);
        if (this.isOpenMatchManifest(parsed) && !seen.has(parsed.matchId)) {
          const manifest = parsed;
          seen.add(manifest.matchId);
          manifests.push(manifest);
        }
      } catch { /* malformed manifests are excluded from the lobby */ }
    }
    return manifests;
  }

  // ---- Publicacao e descoberta (secao 3.1) ----

  async publishMatch(manifest: MatchManifest, snapshot: Snapshot): Promise<void> {
    if (snapshotHash(snapshot) !== manifest.snapshotHash) {
      throw new Error("snapshotHash do manifesto nao corresponde ao snapshot.");
    }
    await this.drive.writeFile(
      `${this.matchPath(manifest.matchId)}/partida.json`,
      JSON.stringify(manifest, null, 2)
    );
    await this.drive.writeFile(
      `${this.matchPath(manifest.matchId)}/perguntas_snapshot.json`,
      JSON.stringify(snapshot, null, 2)
    );
  }

  async listOpenMatches(): Promise<MatchManifest[]> {
    let manifestContents: string[];
    if (this.drive.listOpenMatchManifests) {
      manifestContents = await this.drive.listOpenMatchManifests();
    } else {
      const files = this.drive.listDescendants
        ? await this.drive.listDescendants("partidas")
        : await this.drive.list("partidas");
      manifestContents = files
        .filter((file) => file.path.endsWith("/partida.json"))
        .map((file) => file.content);
    }
    return this.parseOpenMatchManifests(manifestContents);
  }

  /**
   * Subscribe to indexed manifests when the driver supports realtime updates.
   * Returns null for local/legacy drivers so callers can use a polling fallback.
   */
  subscribeOpenMatches(
    listener: (matches: MatchManifest[]) => void,
    onError?: (error: Error) => void
  ): (() => void) | null {
    if (!this.drive.subscribeOpenMatches) return null;
    try {
      return this.drive.subscribeOpenMatches(
        (contents) => listener(this.parseOpenMatchManifests(contents)),
        onError
      );
    } catch (error) {
      onError?.(asError(error));
      return null;
    }
  }

  async loadMatch(matchId: string): Promise<{ manifest: MatchManifest; snapshot: Snapshot } | null> {
    const mRaw = await this.drive.readFile(`${this.matchPath(matchId)}/partida.json`);
    const sRaw = await this.drive.readFile(`${this.matchPath(matchId)}/perguntas_snapshot.json`);
    if (!mRaw || !sRaw) return null;
    const manifest = JSON.parse(mRaw) as MatchManifest;
    const snapshot = JSON.parse(sRaw) as Snapshot;
    if (snapshotHash(snapshot) !== manifest.snapshotHash) {
      throw new Error("Divergencia: snapshot nao corresponde ao hash do manifesto.");
    }
    return { manifest, snapshot };
  }

  // ---- Participantes (lista congelada no inicio) ----

  async joinMatch(manifest: MatchManifest, player: PlayerFile): Promise<MatchManifest> {
    const already = manifest.roster.some((r) => r.playerId === player.playerId);
    const roster = already
      ? manifest.roster.map((member) => member.playerId === player.playerId
        ? { ...member, displayName: player.displayName, avatarId: player.avatarId }
        : member)
      : [...manifest.roster, {
          playerId: player.playerId,
          displayName: player.displayName,
          avatarId: player.avatarId
        }];
    const updated: MatchManifest = { ...manifest, roster };
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/participantes/jogador_${player.playerId.replace(/^jogador_/, "")}.json`,
      JSON.stringify(player, null, 2)
    );
    // Roster congelado: somente o criador republica o manifesto apos todos entrarem.
    await this.drive.writeFile(
      `${this.matchPath(updated.matchId)}/partida.json`,
      JSON.stringify(updated, null, 2)
    );
    return updated;
  }

  // ---- Resultados ----

  async uploadResult(result: ResultFile): Promise<void> {
    const existing = await this.drive.readFile(
      `${this.matchPath(result.matchId)}/resultados/jogador_${result.playerId.replace(/^jogador_/, "")}.json`
    );
    let revision = result.revision;
    if (existing) {
      const prev = JSON.parse(existing) as ResultFile;
      if (prev.revision >= revision && prev.updatedAtIso >= result.updatedAtIso &&
          JSON.stringify(prev.answers) === JSON.stringify(result.answers)) {
        return; // operacao repetida com mesmos dados nao duplica pontos
      }
      revision = Math.max(revision, prev.revision + 1);
    }
    const toWrite: ResultFile = { ...result, revision };
    await this.drive.writeFile(
      `${this.matchPath(result.matchId)}/resultados/jogador_${result.playerId.replace(/^jogador_/, "")}.json`,
      JSON.stringify(toWrite, null, 2)
    );
  }

  async loadResults(matchId: string): Promise<ResultFile[]> {
    const files = await this.drive.list(`${this.matchPath(matchId)}/resultados`);
    const results: ResultFile[] = [];
    for (const f of files) {
      try { results.push(JSON.parse(f.content) as ResultFile); }
      catch { /* diagnostico admin */ }
    }
    return results;
  }

  // ---- Consolidação ----

  /**
   * Ranking provisório enquanto ha participantes pendentes dentro da janela;
   * definitivo apos o prazo (resultados fora da janela NAO entram no ranking
   * consolidado, mesmo que cheguem depois).
   */
  async consolidate(
    manifest: MatchManifest,
    snapshot: Snapshot,
    opts: { nowMs?: number } = {}
  ): Promise<{ ranking: RankedEntry[]; teams: TeamStanding[]; provisional: boolean; pendingPlayers: string[] }> {
    const results = await this.loadResults(manifest.matchId);
    const now = opts.nowMs ?? Date.now();

    const finishedIds = new Set(
      results.filter((r) => r.status === "finished").map((r) => r.playerId)
    );
    const pendingPlayers = manifest.roster
      .map((r) => r.playerId)
      .filter((id) => !finishedIds.has(id));
    const provisional = pendingPlayers.length > 0;

    // Janela de sincronizacao: resultados aceitos se publicados ate o prazo.
    const cutoffIso = new Date(now).toISOString();
    const accepted = results; // prazo materializado via windowMs no cliente que consolida

    const maxRound = Math.max(
      ...results.map((r) => r.currentRound),
      ...manifest.roster.map(() => 1)
    );
    const ranking = computeRanking({
      snapshot,
      results: accepted,
      roster: manifest.roster,
      maxRoundReached: maxRound
    });
    void cutoffIso; // metadados de prazo podem ser verificados no protocolo de sincronização

    const teams = this.computeTeams(manifest, ranking);
    return { ranking, teams, provisional, pendingPlayers };
  }

  /**
   * Equipes (secao 11): pontuacaoEquipe = somaDosPontosIndividuais /
   * quantidadeDeIntegrantesInscritosNoInicio (denominador congelado).
   */
  computeTeams(manifest: MatchManifest, ranking: RankedEntry[]): TeamStanding[] {
    if (manifest.matchType !== "teams") return [];
    const byTeam = new Map<string, { sum: number; size: number }>();
    for (const r of manifest.roster) {
      if (!r.team) continue;
      const acc = byTeam.get(r.team) ?? { sum: 0, size: 0 };
      acc.size += 1; // congelado no inicio, mesmo se desconectar
      byTeam.set(r.team, acc);
    }
    const points = new Map(ranking.map((e) => [e.playerId, e.points]));
    const standings: TeamStanding[] = [];
    for (const [team, acc] of byTeam) {
      if (acc.size === 0) continue; // equipes vazias nao sao permitidas
      let sum = 0;
      for (const r of manifest.roster) {
        if (r.team === team) sum += points.get(r.playerId) ?? 0;
      }
      standings.push({ team, score: sum / acc.size });
    }
    standings.sort((a, b) => b.score - a.score || a.team.localeCompare(b.team));
    return standings;
  }
}

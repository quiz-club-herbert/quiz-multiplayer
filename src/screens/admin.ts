import type { App } from "../app.js";
import { el, toast } from "../components/ui.js";

/**
 * Tela administrativa (seção 23 do plano / Fase 7): diagnóstico de pacotes
 * inválidos, conflitos, listagem/cancelamento de partidas e métricas.
 * Permissões reais dependem do modelo de autenticação e das regras Firestore.
 */
export async function adminScreen(root: HTMLElement, app: App) {
  if (app.mode === "firebase" && !app.auth?.isAdmin) {
    root.replaceChildren(el("section", { class: "card" }, [
      el("h1", {}, ["Acesso reservado"]),
      el("p", { class: "muted" }, ["Esta área só está disponível para a conta administradora."])
    ]));
    return;
  }

  root.append(el("header", { class: "page-heading" }, [
    el("div", {}, [
      el("p", { class: "eyebrow" }, ["FERRAMENTAS DO GRUPO"]),
      el("h1", { class: "logo" }, ["Administração"])
    ]),
    el("button", { class: "text-button", onclick: () => void app.navigate(async (r, a) => {
      const { homeScreen } = await import("./home.js");
      await homeScreen(r, a);
    }) }, ["← Início"])
  ]));

  if (app.auth?.isAdmin) root.append(await invitedMembersCard(app));

  const catalog = await app.refreshCatalog();

  const fileInput = el("input", {
    class: "pack-file-input",
    type: "file",
    accept: ".json,application/json",
    "aria-label": "Escolher pacote de perguntas em JSON",
    onchange: async (event: Event) => {
      const input = event.currentTarget as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      input.disabled = true;
      try {
        await app.importQuestionPack(file.name, await file.text());
        toast("Pacote importado e validado.");
        await app.navigate(adminScreen);
      } catch (error) {
        toast("Não foi possível importar: " + (error as Error).message);
        input.disabled = false;
        input.value = "";
      }
    }
  });
  root.append(el("section", { class: "card pack-import-card" }, [
    el("h2", {}, ["Adicionar pacote de perguntas"]),
    el("p", { class: "muted" }, [
      app.mode === "firebase"
        ? "Escolhe um ficheiro .json no teu dispositivo. O pacote é validado antes de entrar no catálogo partilhado."
        : "Escolhe um ficheiro .json no teu dispositivo. O pacote válido fica guardado neste navegador."
    ]),
    fileInput
  ]));

  // ---- Diagnóstico de pacotes ----
  const validCard = el("div", { class: "card" }, [
    el("h2", {}, [`📦 Catálogo jogável (${catalog.valid.length} pacote(s))`]),
    ...catalog.valid.map((v) => el("div", { class: "list-item mt" }, [
      el("div", { class: "grow" }, [
        el("strong", {}, [v.pack.title]),
        el("div", { class: "muted" }, [
          `${v.pack.packId} v${v.pack.packVersion} · ${v.pack.category}/${v.pack.subcategory} · ${v.pack.questions.length} perguntas`
        ])
      ]),
      el("span", { class: "badge green" }, ["válido"])
    ]))
  ]);
  root.append(validCard);

  if (catalog.invalid.length > 0) {
    root.append(el("div", { class: "card" }, [
      el("h2", {}, [`🚫 Diagnóstico de pacotes inválidos (${catalog.invalid.length})`]),
      el("p", { class: "muted" }, ["Arquivos inválidos ficam fora do catálogo jogável e podem ser revalidados após correção externa."]),
      ...catalog.invalid.map((i) => el("div", { class: "card mt", style: "margin-top:10px;padding:12px" }, [
        el("strong", {}, [i.file]),
        ...i.errors.slice(0, 12).map((e) => el("p", { class: "error-text", style: "font-size:0.85rem" }, [e]))
      ]))
    ]));
  }

  if (catalog.conflicts.length > 0) {
    root.append(el("div", { class: "card" }, [
      el("h2", {}, ["⚠️ Conflitos de packId"]),
      ...catalog.conflicts.map((c) => el("p", { class: "error-text" }, [c]))
    ]));
  }

  // ---- Partidas ----
  const matchesCard = el("div", { class: "card" }, [el("h2", {}, ["Partidas"])]);
  root.append(matchesCard);

  async function refreshMatches() {
    const matches = await app.sync.listOpenMatches();
    const rows: HTMLElement[] = [];
    if (matches.length === 0) rows.push(el("p", { class: "muted" }, ["Nenhuma partida ativa."]));
    for (const m of matches) {
      rows.push(el("div", { class: "list-item mt" }, [
        el("div", { class: "grow" }, [
          el("strong", {}, [m.title]),
          el("div", { class: "muted" }, [
            `${m.matchId} · ${m.status} · ${m.roster.length} jogador(es) · ${m.rounds.length} rodada(s)`
          ])
        ]),
        el("button", {
          class: "danger",
          onclick: async () => {
            if (!confirm(`Cancelar "${m.title}"?`)) return;
            const loaded = await app.sync.loadMatch(m.matchId);
            if (loaded) {
              await app.driver.writeFile(
                `partidas/${m.matchId}/partida.json`,
                JSON.stringify({ ...loaded.manifest, status: "cancelled" }, null, 2)
              );
              toast("Partida cancelada.");
              await refreshMatches();
            }
          }
        }, ["Cancelar"])
      ]));
    }
    matchesCard.replaceChildren(el("h2", {}, ["Partidas"]), ...rows);
  }
  await refreshMatches();

  // ---- Métricas ----
  const packs = catalog.valid.map((v) => v.pack);
  const totalQuestions = packs.reduce((a, p) => a + p.questions.length, 0);
  root.append(el("div", { class: "card" }, [
    el("h2", {}, ["Métricas"]),
    el("p", { class: "muted" }, [
      `${packs.length} pacote(s) válido(s) · ${totalQuestions} perguntas · ` +
      `modo: ${app.mode} · armazenamento: ${app.driver.kind}`
    ])
  ]));
}

async function invitedMembersCard(app: App): Promise<HTMLElement> {
  const card = el("section", { class: "card invited-members-card" }, [
    el("h2", {}, ["Contas convidadas"]),
    el("p", { class: "muted" }, ["Cria uma conta por jogador. Cada pessoa pode mudar a própria senha; tu podes redefini-la ou revogar o acesso."])
  ]);
  if (!app.adminApi) {
    card.append(el("p", { class: "storage-notice", role: "status" }, [
      "O serviço seguro de gestão de contas ainda não está configurado."
    ]));
    return card;
  }

  const status = el("p", { class: "muted", role: "status", "aria-live": "polite" }, []);
  const membersList = el("div", { class: "invited-members-list" }, []);
  const username = el("input", {
    type: "text", minlength: "3", maxlength: "20", autocomplete: "off",
    placeholder: "ex.: ana_7", "aria-label": "Nome de acesso do novo jogador", required: true
  });
  const initialPassword = el("input", {
    type: "password", minlength: "10", maxlength: "128", autocomplete: "new-password",
    placeholder: "Mínimo de 10 caracteres", "aria-label": "Senha inicial", required: true
  });
  const createForm = el("form", { class: "member-create-form" }, [
    el("label", { class: "field-label" }, ["Nome de acesso", username]),
    el("label", { class: "field-label" }, ["Senha inicial", initialPassword]),
    el("button", { class: "play-button", type: "submit" }, ["Criar conta"])
  ]);
  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = createForm.querySelector<HTMLButtonElement>("button[type=submit]")!;
    if (initialPassword.value.length < 10) {
      status.textContent = "A senha inicial precisa de pelo menos 10 caracteres.";
      initialPassword.focus();
      return;
    }
    button.disabled = true;
    status.textContent = "A criar a conta…";
    try {
      const created = await app.adminApi!.createMember(username.value, initialPassword.value);
      initialPassword.value = "";
      username.value = "";
      status.textContent = `Conta ${created.username} criada. Entrega a senha inicial ao jogador em privado.`;
      await refreshMembers();
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally {
      button.disabled = false;
    }
  });

  async function refreshMembers() {
    try {
      const members = await app.adminApi!.listMembers();
      if (members.length === 0) {
        membersList.replaceChildren(el("p", { class: "muted" }, ["Ainda não há contas convidadas."]));
        return;
      }
      membersList.replaceChildren(...members.map((member) => {
        const newPassword = el("input", {
          type: "password", minlength: "10", maxlength: "128", autocomplete: "new-password",
          placeholder: "Nova senha", "aria-label": `Nova senha para ${member.username}`
        });
        const reset = el("button", { class: "secondary-button", type: "button" }, ["Redefinir senha"]);
        const remove = el("button", { class: "danger", type: "button" }, ["Revogar acesso"]);
        reset.addEventListener("click", async () => {
          if (newPassword.value.length < 10) {
            status.textContent = "A nova senha precisa de pelo menos 10 caracteres.";
            newPassword.focus();
            return;
          }
          reset.disabled = true;
          try {
            await app.adminApi!.resetPassword(member.uid, newPassword.value);
            newPassword.value = "";
            status.textContent = `Senha de ${member.username} redefinida.`;
          } catch (error) {
            status.textContent = (error as Error).message;
          } finally {
            reset.disabled = false;
          }
        });
        remove.addEventListener("click", async () => {
          if (!confirm(`Revogar o acesso de ${member.username}?`)) return;
          remove.disabled = true;
          try {
            await app.adminApi!.removeMember(member.uid);
            status.textContent = `Acesso de ${member.username} revogado.`;
            await refreshMembers();
          } catch (error) {
            status.textContent = (error as Error).message;
            remove.disabled = false;
          }
        });
        return el("div", { class: "invited-member-row" }, [
          el("strong", {}, [member.username, member.active === false ? " · revogada" : ""]),
          newPassword,
          reset,
          remove
        ]);
      }));
    } catch (error) {
      membersList.replaceChildren(el("p", { class: "error-text", role: "status" }, [
        `Não foi possível carregar as contas. ${(error as Error).message}`
      ]));
    }
  }

  card.append(createForm, status, membersList);
  await refreshMembers();
  return card;
}

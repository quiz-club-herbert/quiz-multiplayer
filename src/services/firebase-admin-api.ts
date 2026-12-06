export interface MemberAccount {
  uid: string;
  username: string;
  active?: boolean;
}

export class FirebaseAdminApiClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;

  constructor(
    baseUrl: string,
    private readonly tokenProvider: () => Promise<string>,
    fetcher: typeof fetch = fetch
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetcher = fetcher.bind(globalThis);
  }

  listMembers(): Promise<MemberAccount[]> {
    return this.request<MemberAccount[]>("/admin/members");
  }

  createMember(username: string, password: string): Promise<MemberAccount> {
    return this.request<MemberAccount>("/admin/members", {
      method: "POST",
      body: JSON.stringify({ username, password })
    });
  }

  resetPassword(uid: string, password: string): Promise<void> {
    return this.request<void>(`/admin/members/${encodeURIComponent(uid)}/password`, {
      method: "PUT",
      body: JSON.stringify({ password })
    });
  }

  removeMember(uid: string): Promise<void> {
    return this.request<void>(`/admin/members/${encodeURIComponent(uid)}`, { method: "DELETE" });
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.tokenProvider();
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...init.headers
      }
    });

    if (!response.ok) {
      let code = "";
      try {
        const body = await response.json() as { error?: unknown };
        if (typeof body.error === "string") code = body.error;
      } catch { /* respostas sem JSON usam a mensagem genérica */ }
      const message = response.status === 401
        ? "A sessão expirou. Entra novamente para continuar."
        : response.status === 403
          ? "Esta ação está disponível apenas para a conta administradora."
          : response.status === 409 && code === "username-already-exists"
            ? "Esse nome de acesso já está em uso."
            : response.status === 409
              ? "Esta conta está revogada ou precisa de atenção do administrador."
              : response.status === 404
                ? "A conta de jogador não foi encontrada. Atualiza a lista e tenta novamente."
            : "Não foi possível concluir a operação de contas. Tenta novamente mais tarde.";
      throw new Error(message);
    }

    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }
}

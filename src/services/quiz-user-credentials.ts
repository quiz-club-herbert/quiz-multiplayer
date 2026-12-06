const USERNAME_PATTERN = /^[a-z0-9._-]{3,20}$/;
const INTERNAL_EMAIL_DOMAIN = "members.quiz-club.invalid";

export function normalizeUsername(input: string): string {
  const username = input.normalize("NFKC").trim().toLowerCase();
  if (!USERNAME_PATTERN.test(username)) {
    throw new Error("O nome de acesso deve ter 3 a 20 caracteres: letras, números, ponto, traço ou sublinhado.");
  }
  return username;
}

export function usernameToAuthEmail(input: string): string {
  return `${normalizeUsername(input)}@${INTERNAL_EMAIL_DOMAIN}`;
}

export function isAdminEmail(email: string | null | undefined, adminEmail: string): boolean {
  return Boolean(email?.trim()) && email!.trim().toLowerCase() === adminEmail.trim().toLowerCase();
}

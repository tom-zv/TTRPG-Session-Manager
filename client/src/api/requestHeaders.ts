/** null means signed out. A blocked read tells us nothing about another tab's session. */
export function storedSessionToken(): string | null | undefined {
  try {
    return localStorage.getItem("sessionToken");
  } catch {
    return undefined;
  }
}

/** The bearer header alone, for requests that do not send JSON (uploads, images). */
export function bearerHeaders(): Record<string, string> {
  const token = storedSessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function authenticatedJsonHeaders(): Record<string, string> {
  return { "Content-Type": "application/json", ...bearerHeaders() };
}

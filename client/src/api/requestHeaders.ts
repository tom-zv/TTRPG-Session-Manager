/** The bearer header alone, for requests that do not send JSON (uploads, images). */
export function bearerHeaders(): Record<string, string> {
  const token = localStorage.getItem("sessionToken");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function authenticatedJsonHeaders(): Record<string, string> {
  return { "Content-Type": "application/json", ...bearerHeaders() };
}

export type PageScopeMode = "current" | "all" | "custom" | "last" | "first_last";

export function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Parses Portuguese/Adobe-style page lists such as "1, 3-5, 10" into sorted unique 1-based page numbers.
 */
export function parseCustomPages(expr: string, totalPages: number): number[] {
  if (totalPages <= 0) return [];
  const set = new Set<number>();
  for (const part of expr.split(/[;,]/)) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes("-")) {
      const [aRaw, bRaw] = token.split("-");
      const a = parseInt(aRaw.trim(), 10);
      const b = parseInt(bRaw.trim(), 10);
      if (!Number.isNaN(a) && !Number.isNaN(b)) {
        const start = Math.max(1, Math.min(a, b));
        const end = Math.min(totalPages, Math.max(a, b));
        for (let p = start; p <= end; p++) set.add(p);
      }
    } else {
      const p = parseInt(token, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= totalPages) set.add(p);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Resolves a placement's page scope into concrete 1-based page numbers.
 */
export function resolveScopePages(
  scope: PageScopeMode,
  originPage: number,
  totalPages: number,
  customExpr: string
): number[] {
  if (totalPages <= 0) return [originPage];
  switch (scope) {
    case "current":
      return [Math.max(1, Math.min(totalPages, originPage))];
    case "all":
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    case "last":
      return [totalPages];
    case "first_last":
      return totalPages === 1 ? [1] : [1, totalPages];
    case "custom": {
      const parsed = parseCustomPages(customExpr, totalPages);
      return parsed.length > 0 ? parsed : [Math.max(1, Math.min(totalPages, originPage))];
    }
  }
}

export function describeScope(
  scope: PageScopeMode,
  originPage: number,
  totalPages: number,
  customExpr: string
): string {
  switch (scope) {
    case "current":
      return `Somente pág. ${originPage}`;
    case "all":
      return `Todas (${totalPages} págs.)`;
    case "last":
      return `Última pág. (${totalPages})`;
    case "first_last":
      return totalPages > 1 ? `1ª e última (1, ${totalPages})` : "Pág. 1";
    case "custom": {
      const list = parseCustomPages(customExpr, totalPages);
      return list.length > 0 ? `Págs.: ${customExpr.trim()} (${list.length})` : `Pág. ${originPage}`;
    }
  }
}
